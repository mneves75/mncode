import { applyMncodeEnvAliases } from "@t3tools/shared/productIdentity";

require("./compileCache.cjs");
// Before main loads, so its config and the backend it spawns see the aliased names.
applyMncodeEnvAliases(process.env);
require("./main.cjs");
