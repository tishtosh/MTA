import { start } from "./lib.mjs";

try {
    start();
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
