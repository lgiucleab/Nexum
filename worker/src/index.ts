/** Worker entry (routes come in the auth task). */
export { UserSync } from "./user";
export default { fetch: () => new Response("not found", { status: 404 }) };
