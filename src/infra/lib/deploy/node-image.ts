// review status:unreviewed

/**
 * The digests of the `node` images a key or a link meets: the engine image (the deploy key), the builder (its links), and the bases
 * of the images the builder bakes, which run beside the services' runtime secrets and the host Docker socket. Whoever controls a tag on
 * Docker Hub can move it; a digest names one image. An app's root `engines.node` picks the version, and a CLI release adds its digests
 * here, each the index digest `docker buildx imagetools inspect node:<version>-<variant>` prints.
 */
const nodeImageDigests: Record<string, Record<NodeImageVariant, string>> = {
  '26.12.1': {
    alpine: 'sha256:40cd011b55415bc894e45b02fdd5a5dfde056921b7d23a64c74f80497af48797',
    bookworm: 'sha256:5c4012d11d9857c42713ba511fbc19645cac1706bb710d51d42b0d301dff7f88',
    'bookworm-slim': 'sha256:28147155d47dc31abe0a46e0d12b59b2fb3d0a2dcc5dc65fce76a074180b16fe',
  },
  '26.13.0': {
    alpine: 'sha256:c6ad9e9c1d80f6eb607c26b4b0a132ff7a2344fad1c78ea3baa2a7d4c8de6d94',
    bookworm: 'sha256:fa52d1669505e29b58c042875b1d65c229e0787a3610fd52869b22b68e480853',
    'bookworm-slim': 'sha256:bc0a2afd3b74ce12222fc8bab99271e66257f021078f5f4a5d687a77d280c1d9',
  },
  '26.13.1': {
    alpine: 'sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5',
    bookworm: 'sha256:b7087bc4d973034b30854b378ba107f9fab622b47514cb7e2592e41b8bab8d49',
    'bookworm-slim': 'sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1',
  },
  '26.14.0': {
    alpine: 'sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f',
    bookworm: 'sha256:a267362a914c45558402f13d3060af8fabefaee587799f2bb03f688108779f4d',
    'bookworm-slim': 'sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c',
  },
  '26.15.0': {
    alpine: 'sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e',
    bookworm: 'sha256:b355f0cc26c413eda7a4e04be3d14a992b5aa37ee2a5d772f626f01f77c47255',
    'bookworm-slim': 'sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f',
  },
};

/**
 * `alpine` is the service images' base, `bookworm-slim` the builder's and the boot image's; `bookworm` has git and curl (the engine image
 * fetches with it).
 */
export type NodeImageVariant = 'alpine' | 'bookworm' | 'bookworm-slim';

/**
 * The `node` image at a Node version, pinned by digest.
 * @throws when the version has no digest here: a CLI release adds it
 */
export function pinnedNodeImage(nodeVersion: string, variant: NodeImageVariant): string {
  const digest = nodeImageDigests[nodeVersion]?.[variant];
  if (!digest) {
    throw new Error(
      `@cellajs/cli pins no digest of node:${nodeVersion}-${variant}: set the root package.json's engines.node to a Node it pins (${Object.keys(nodeImageDigests).join(', ')}), or upgrade @cellajs/cli to a release that pins ${nodeVersion}`,
    );
  }
  return `docker.io/library/node:${nodeVersion}-${variant}@${digest}`;
}
