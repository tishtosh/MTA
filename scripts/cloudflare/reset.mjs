import { reset, hasFlag } from "./lib.mjs";

try {
    await reset({
        yes: hasFlag("--yes") || hasFlag("-y"),
        offline: hasFlag("--offline"),
        deleteOnly: hasFlag("--delete-only"),
    });
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
