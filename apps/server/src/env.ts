import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().default(4000),
  JWT_SECRET: z.string().min(16, "JWT_SECRET must be at least 16 chars"),
  DATABASE_URL: z.string().default("file:./dev.db"),
  CLIENT_ORIGIN: z.string().default("http://localhost:5173"),
});
export const env = schema.parse(process.env);
export const isProd = env.NODE_ENV === "production";
