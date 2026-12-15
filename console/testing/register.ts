// `node --test --import ./testing/register.ts`: lets the tests load the data-table blocks' modules,
// which import with the `@/` alias and without extensions, as Vite resolves them (resolve.ts).
import { register } from "node:module";

register("./resolve.ts", import.meta.url);
