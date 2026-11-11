/** {{name}} substitution (spaces inside the braces allowed); throws on an unknown param. */
export function renderParams(text: string, params: Record<string, string>): string {
  return text.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_m, name: string) => {
    if (!Object.hasOwn(params, name)) throw new Error(`unknown param: ${name}`);
    return params[name]!;
  });
}
