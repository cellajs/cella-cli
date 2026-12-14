// review status:unreviewed

import { rmSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { check, makeRepo } from '../../tests/helpers/style-repo';
import { frontendRules } from './frontend-rules';

// The attachment module's query.ts registers a range fetch, as a synced product's does
const root = makeRepo({
  'frontend/src/modules/attachment/query.ts': "registerEntityQueryKeys('attachment', keys, rangeFetch);\n",
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const file = 'frontend/src/modules/example/use-example.ts';
const rules = (source: string) => check(frontendRules, file, source, { root }).map(({ rule, message }) => `${rule}: ${message}`);

describe('memo-dependency-unread', () => {
  it('reports a dependency the callback never reads', () => {
    const source = 'const menu = useMemo(() => buildMenu(userId), [userId, recomputeKey]);';
    expect(rules(source)).toEqual([expect.stringMatching(/^memo-dependency-unread: recomputeKey is a dependency the callback never reads/)]);
  });

  it('accepts dependencies read through a property, a call or a nested function', () => {
    const source = [
      'const a = useMemo(() => items.filter((item) => item.id === selected.id), [items, selected.id]);',
      'const b = useCallback(() => store.getState().close(id), [store, id]);',
    ].join('\n');
    expect(rules(source)).toEqual([]);
  });

  it('leaves a callback passed by name alone', () => {
    expect(rules('const run = useCallback(handler, [handler, version]);')).toEqual([]);
  });
});

describe('route-context-selector', () => {
  it('reports route context read whole, through a route api or the router hook', () => {
    const source = ['const context = routeApi.useRouteContext();', "const { organization } = useRouteContext({ from: '/board' });"].join('\n');
    expect(rules(source)).toEqual([
      expect.stringMatching(/^route-context-selector: useRouteContext\(\) renders again on every navigation/),
      expect.stringMatching(/^route-context-selector: /),
    ]);
  });

  it('accepts a selected value, and options passed by name or spread', () => {
    const source = [
      'const organizationId = routeApi.useRouteContext({ select: (context) => context.organization.id });',
      'const tenantId = routeApi.useRouteContext(options);',
      "const slug = useRouteContext({ from: '/board', ...rest });",
    ].join('\n');
    expect(rules(source)).toEqual([]);
  });
});

describe('form-no-validate', () => {
  const component = 'frontend/src/modules/example/example-form.tsx';
  const found = (source: string) => check(frontendRules, component, source, { root }).map(({ rule }) => rule);

  it('reports a form react-hook-form validates without noValidate', () => {
    const source = ['export function ExampleForm() {', '  return <form onSubmit={form.handleSubmit(onSubmit)} />;', '}'].join('\n');
    expect(found(source)).toEqual(['form-no-validate']);
  });

  it('accepts noValidate and a form the browser posts', () => {
    const source = [
      'export function ExampleForm() {',
      '  return (',
      '    <>',
      '      <form noValidate onSubmit={form.handleSubmit(onSubmit)} />',
      '      <form method="post" action="/confirm" />',
      '    </>',
      '  );',
      '}',
    ].join('\n');
    expect(found(source)).toEqual([]);
  });
});

describe('button-press-cancel', () => {
  const component = 'frontend/src/modules/example/example.tsx';
  const found = (source: string) => check(frontendRules, component, source, { root }).map(({ rule }) => rule);

  it('reports a Button that cancels the press nudge with a translate class, plain, important or conditional', () => {
    const source = [
      'export function Example({ flat }: { flat: boolean }) {',
      '  return (',
      '    <>',
      '      <Button className="size-6 active:translate-y-0" />',
      '      <Button className="active:translate-y-0!" />',
      "      <Button className={cn('size-6', flat && 'active:translate-y-0')} />",
      '    </>',
      '  );',
      '}',
    ].join('\n');
    expect(found(source)).toEqual(['button-press-cancel', 'button-press-cancel', 'button-press-cancel']);
  });

  it('accepts press={false}, and the class on an element that is no Button', () => {
    const source = [
      'export function Example() {',
      '  return (',
      '    <>',
      '      <Button press={false} className="size-6" />',
      '      <div className="hover:-translate-y-1 active:translate-y-0" />',
      '    </>',
      '  );',
      '}',
    ].join('\n');
    expect(found(source)).toEqual([]);
  });
});

describe('hover-underline', () => {
  const component = 'frontend/src/modules/example/example.tsx';
  const found = (source: string) => check(frontendRules, component, source, { root }).map(({ rule }) => rule);

  it('reports hover:underline without link-decoration on its element, plain or conditional', () => {
    const source = [
      'export function Example({ link }: { link: boolean }) {',
      '  return (',
      '    <>',
      '      <Link className="truncate underline-offset-4 hover:underline" />',
      "      <span className={cn('truncate', link && 'hover:underline')} />",
      '    </>',
      '  );',
      '}',
    ].join('\n');
    expect(found(source)).toEqual(['hover-underline', 'hover-underline']);
  });

  it('accepts link-decoration beside it, under a variant too, and link-reveal', () => {
    const source = [
      'export function Example() {',
      '  return (',
      '    <>',
      '      <Link className="link-decoration active:link-decoration-strong hover:underline" />',
      '      <span className="group-data-[on=true]:link-decoration group-data-[on=true]:hover:underline" />',
      '      <Link className="link-reveal" />',
      '    </>',
      '  );',
      '}',
    ].join('\n');
    expect(found(source)).toEqual([]);
  });
});

describe('class-constant', () => {
  const found = (path: string, source: string) =>
    check(frontendRules, path, source, { root }).flatMap(({ rule, message }) => (rule === 'class-constant' ? [message.split(' ')[0]] : []));

  it('reports an exported tw, cn or class string outside modules/ui/', () => {
    const source = [
      'export const rowClass = tw`flex items-center`;',
      "export const cellClass = cn('px-2', dense && 'py-1');",
      "export const chromeFill = 'bg-muted dark:bg-muted-foreground';",
      "export const ringClass = 'outline-none';",
      "export const fade = 'data-[on]:opacity-0' as const;",
    ].join('\n');
    expect(found(file, source)).toEqual(['rowClass', 'cellClass', 'chromeFill', 'ringClass', 'fade']);
  });

  it('accepts an id, a storage key, a constant of one file, one in modules/ui/, and a kept file of the template', () => {
    const source = [
      "export const inviteDialogId = 'invite-users';",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture line is source holding a template literal
      'export const storageKey = `${prefix}-user`;',
      "const localClass = 'flex gap-2';",
    ].join('\n');
    expect(found(file, source)).toEqual([]);
    expect(found('frontend/src/modules/ui/input.tsx', "export const inputClass = 'h-9 rounded-md';")).toEqual([]);
    expect(found('frontend/src/modules/common/row-expand-toggle.tsx', "export const expandRowLinkClass = cn('flex');")).toEqual([]);
  });
});

describe('reorder-grip', () => {
  const component = 'frontend/src/modules/example/example.tsx';
  const found = (source: string, path = component) => check(frontendRules, path, source, { root }).map(({ rule }) => rule);
  const gripImport = "import { GripVerticalIcon } from 'lucide-react';";

  it('reports a grip icon in a file that renders no reorder handle', () => {
    expect(found(gripImport)).toEqual(['reorder-grip']);
  });

  it('accepts a grip beside ReorderHandle or reorderColumn, and in the drag preview', () => {
    expect(found(`${gripImport}\nimport { ReorderHandle } from '~/modules/common/reorder-handle/reorder-handle';`)).toEqual([]);
    expect(found(`${gripImport}\nimport { reorderColumn } from '~/modules/common/data-table/reorder-column';`)).toEqual([]);
    expect(found(gripImport, 'frontend/src/modules/common/data-table/row-drag-preview.tsx')).toEqual([]);
  });
});

describe('product-cache-write', () => {
  const found = (path: string, source: string) => check(frontendRules, path, source, { root }).map(({ rule }) => rule);
  const write = 'queryClient.setQueryData(keys.detail.byId(id), row);';
  const cancel = 'await queryClient.cancelQueries({ queryKey: keys.list.org(organizationId) });';
  const registration = (args: string) => `registerEntityQueryKeys(${args});\n${write}`;

  it('reports a direct write or cancel in query code and in the module of a synced product, which registers a range fetch', () => {
    expect(found('frontend/src/query/sync/example.ts', write)).toEqual(['product-cache-write']);
    expect(found('frontend/src/modules/task/query.ts', registration("'task', keys, rangeFetch"))).toEqual(['product-cache-write']);
    expect(found('frontend/src/modules/attachment/query-mutations.ts', cancel)).toEqual(['product-cache-write']);
  });

  it('accepts the helpers themselves, and a channel module', () => {
    expect(found('frontend/src/query/lists/cache-mutations.ts', `${write}\n${cancel}`)).toEqual([]);
    expect(found('frontend/src/query/basic/cache-mutations.ts', `${write}\n${cancel}`)).toEqual([]);
    expect(found('frontend/src/modules/organization/query.ts', registration("'organization', keys"))).toEqual([]);
    expect(found('frontend/src/modules/organization/organization-page.tsx', cancel)).toEqual([]);
  });
});
