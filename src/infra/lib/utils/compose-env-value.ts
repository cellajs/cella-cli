// review:unreviewed

/**
 * Why `value` cannot be written as one `KEY='value'` line in an env file, which Compose reads literally; undefined when it can.
 * A `'` in the value would end the quote, and single quotes have no escape. Compose reads `\'` at the end as an escaped quote: a value
 * that ends in `\` leaves the quote open and fails the whole file.
 */
export function envFileFault(value: string): 'empty' | 'multiline' | 'quote' | undefined {
  if (value === '') return 'empty';
  if (value.includes('\n') || value.includes('\r')) return 'multiline';
  if (value.includes("'") || value.endsWith('\\')) return 'quote';
  return undefined;
}
