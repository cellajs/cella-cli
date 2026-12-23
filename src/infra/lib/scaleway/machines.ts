// review:unreviewed

import { setTimeout as sleep } from 'node:timers/promises';
import { pollUntil, retry } from '../utils/retry';
import { type ScwAuth, scwErrorStatus, scwFetch, scwSend, scwText } from './scw-fetch';

/** A machine as the Instance API returns it. */
interface ScwServer {
  id: string;
  name: string;
  state: string;
  tags?: string[];
  volumes?: Record<string, { id: string; volume_type?: string }>;
}

const instanceApi = (zone: string) => `https://api.scaleway.com/instance/v1/zones/${zone}`;

/** A private NIC in the one Instance API version that sets its security group, where a v1 NIC keeps its id. */
const privateInterfaceUrl = (zone: string, nicId: string) =>
  `https://api.scaleway.com/instance/v2alpha1/zones/${zone}/private-network-interfaces/${nicId}`;

/** What a deploy makes a machine of. */
interface MachineSpec {
  name: string;
  /** The commercial type, such as `DEV1-S`. */
  type: string;
  /** A marketplace label, such as `docker`, or an image id. */
  image: string;
  projectId: string;
  /** The group of both interfaces, the public one and the private NIC. */
  securityGroupId: string;
  tags: readonly string[];
  /** Size of a Block Storage root volume; without it the image's own root volume. */
  volumeBytes?: number;
  /** User data by key, written before the first power-on: `cloud-init` for cloud-init, any other for the machine's own programs to read. */
  userData: Readonly<Record<string, string>>;
  /** The private NIC: the network, and the reserved IPAM address it takes; without one, the network's DHCP picks an address. */
  privateNic?: { privateNetworkId: string; ipamIpId?: string };
}

/** Write one key of a machine's user data; the metadata service serves it to the machine within about a second (0.7 to 1.3 s measured). */
export async function setUserData(auth: ScwAuth, zone: string, serverId: string, key: string, text: string): Promise<void> {
  await scwText(auth, 'PATCH', `${instanceApi(zone)}/servers/${serverId}/user_data/${key}`, text);
}

/** Read one key of a machine's user data. */
export function getUserData(auth: ScwAuth, zone: string, serverId: string, key: string): Promise<string> {
  return scwText(auth, 'GET', `${instanceApi(zone)}/servers/${serverId}/user_data/${key}`);
}

/** Wait until a new private NIC is available, as Scaleway's own Terraform provider does before it changes one. */
async function waitForPrivateNic(auth: ScwAuth, zone: string, serverId: string, nicId: string): Promise<void> {
  const url = `${instanceApi(zone)}/servers/${serverId}/private_nics/${nicId}`;
  const available = await pollUntil(
    async () => {
      const { state } = (await scwFetch<{ private_nic: { state: string } }>(auth, 'GET', url)).private_nic;
      if (state === 'syncing_error') throw new Error(`the private NIC ${nicId} of ${serverId} ended in syncing_error`);
      return state === 'available' || undefined;
    },
    { attempts: 30, intervalMs: 2_000 },
  );
  if (!available) throw new Error(`the private NIC ${nicId} of ${serverId} was not available within 60 s`);
}

/**
 * Set the security group of a private NIC. Scaleway responds to this call with a 500 at times, and a group set twice changes nothing: a 500
 * is sent again.
 */
async function setPrivateNicGroup(auth: ScwAuth, zone: string, nicId: string, securityGroupId: string): Promise<void> {
  const url = privateInterfaceUrl(zone, nicId);
  await retry(() => scwSend(auth, 'PATCH', url, { security_group_id: securityGroupId }), {
    attempts: 4,
    delayMs: 3_000,
    retryable: (error) => scwErrorStatus(error) === 500,
    onRetry: (attempt) => console.warn(`[scw] PATCH ${url} attempt ${attempt} returned 500; retrying`),
  });
}

/**
 * Make a machine and power it on: the server with a public address for egress, its user data, then its private NIC, at a reserved address
 * when one is given, all before the first boot. The security group on both interfaces drops every inbound packet but what it admits. A
 * failure after the server exists deletes it before it is thrown, so no half-made machine keeps an address.
 */
export async function createMachine(auth: ScwAuth, zone: string, spec: MachineSpec): Promise<ScwServer> {
  const { server } = await scwFetch<{ server: ScwServer }>(auth, 'POST', `${instanceApi(zone)}/servers`, {
    name: spec.name,
    commercial_type: spec.type,
    image: spec.image,
    project: spec.projectId,
    dynamic_ip_required: true,
    security_group: spec.securityGroupId,
    tags: [...spec.tags],
    ...(spec.volumeBytes ? { volumes: { 0: { size: spec.volumeBytes, volume_type: 'sbs_volume' } } } : {}),
  });
  try {
    for (const [key, text] of Object.entries(spec.userData)) await setUserData(auth, zone, server.id, key, text);
    if (spec.privateNic) {
      const { private_nic: nic } = await scwFetch<{ private_nic: { id: string } }>(
        auth,
        'POST',
        `${instanceApi(zone)}/servers/${server.id}/private_nics`,
        {
          private_network_id: spec.privateNic.privateNetworkId,
          ...(spec.privateNic.ipamIpId ? { ipam_ip_ids: [spec.privateNic.ipamIpId] } : {}),
        },
      );
      // A NIC without a group of its own passes every packet of the private network to every port.
      await waitForPrivateNic(auth, zone, server.id, nic.id);
      await setPrivateNicGroup(auth, zone, nic.id, spec.securityGroupId);
    }
    await scwSend(auth, 'POST', `${instanceApi(zone)}/servers/${server.id}/action`, { action: 'poweron' });
  } catch (error) {
    // A half-made machine would hold its slot's address: it goes before the failure is reported.
    await deleteMachine(auth, zone, server.id).catch(() => undefined);
    throw error;
  }
  return server;
}

/** The project's machines in a zone whose name starts with `prefix`. */
export async function listMachines(auth: ScwAuth, opts: { zone: string; projectId: string; prefix: string }): Promise<ScwServer[]> {
  const { servers } = await scwFetch<{ servers: ScwServer[] }>(
    auth,
    'GET',
    `${instanceApi(opts.zone)}/servers?project=${opts.projectId}&name=${encodeURIComponent(opts.prefix)}&per_page=100`,
  );
  return servers.filter((server) => server.name.startsWith(opts.prefix));
}

/** One machine, or undefined once it is gone. */
export async function readMachine(auth: ScwAuth, zone: string, serverId: string): Promise<ScwServer | undefined> {
  try {
    return (await scwFetch<{ server: ScwServer }>(auth, 'GET', `${instanceApi(zone)}/servers/${serverId}`)).server;
  } catch (error) {
    if (scwErrorStatus(error) === 404) return undefined;
    throw error;
  }
}

/**
 * Delete a machine: power it off (a shutdown, so its containers get their stop signal), delete it, then the root volume it leaves behind,
 * once detached. A machine or a volume already gone is deleted as asked.
 */
export async function deleteMachine(auth: ScwAuth, zone: string, serverId: string): Promise<void> {
  const server = await readMachine(auth, zone, serverId);
  if (!server) return;
  if (server.state !== 'stopped') {
    const powerOff = () => scwSend(auth, 'POST', `${instanceApi(zone)}/servers/${server.id}/action`, { action: 'poweroff' }).catch(() => undefined);
    await powerOff();
    for (let tries = 0; tries < 40; tries++) {
      const now = await readMachine(auth, zone, server.id);
      if (!now || now.state === 'stopped') break;
      // A builder halts itself when it is done, into 'stopped in place', where a poweroff sent during that shutdown leaves it: send it again.
      if (now.state === 'stopped in place') await powerOff();
      await sleep(5_000);
    }
  }
  await scwSend(auth, 'DELETE', `${instanceApi(zone)}/servers/${server.id}`);
  for (const volume of Object.values(server.volumes ?? {})) {
    // A local volume is the Instance API's; every other one Block Storage's.
    const url =
      volume.volume_type === 'l_ssd'
        ? `${instanceApi(zone)}/volumes/${volume.id}`
        : `https://api.scaleway.com/block/v1/zones/${zone}/volumes/${volume.id}`;
    let done = false;
    for (let tries = 0; tries < 12 && !done; tries++) {
      done = await scwSend(auth, 'DELETE', url).then(
        () => true,
        (error: unknown) => scwErrorStatus(error) === 404,
      );
      if (!done) await sleep(5_000);
    }
    // No later run finds the volume through its server, which is gone: the inventory lists it until it is deleted in the console.
    if (!done) console.warn(`the volume ${volume.id} of ${server.name} could not be deleted: delete it in the console`);
  }
}

/**
 * Delete every machine of a project whose name starts with `prefix`, with its root volume: builders, before and after a build, and at a
 * teardown. Returns the names deleted.
 */
export async function removeMachines(auth: ScwAuth, opts: { projectId: string; zone: string; prefix: string }): Promise<string[]> {
  const removed: string[] = [];
  for (const server of await listMachines(auth, opts)) {
    await deleteMachine(auth, opts.zone, server.id);
    removed.push(server.name);
  }
  return removed;
}
