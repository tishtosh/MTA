import { deployStaging } from "./lib.mjs";

try {
    deployStaging();
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
