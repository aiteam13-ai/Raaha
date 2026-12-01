import { defineConfig } from "vitest/config";
export default defineConfig({ test: { env: { NODE_ENV: "test", JWT_SECRET: "test-secret-0123456789abcdef", DATABASE_URL: "file:./test.db", OSRM_URL: "http://127.0.0.1:9" }, fileParallelism: false } });
