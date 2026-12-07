import { setup } from "./lib.mjs";

try {
    setup();
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
