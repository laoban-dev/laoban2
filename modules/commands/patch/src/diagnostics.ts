export const reason=(e:unknown)=>e instanceof Error?e.message:String(e);
export const errorDetails=(e:unknown)=>Array.isArray((e as {errors?:unknown}|null)?.errors)?(e as {errors:string[]}).errors.join('\n'):reason(e);
