import { stop } from "./lib.mjs";

try {
    stop();
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
