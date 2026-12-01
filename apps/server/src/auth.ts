import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import type { PublicUser, Role } from "@raaha/shared";
import { env } from "./env";

export interface AuthClaims { sub: string; role: Role }

export function signToken(user: { id: string; role: string }): string {
  return jwt.sign({ sub: user.id, role: user.role as Role }, env.JWT_SECRET, { expiresIn: "7d" });
}

export function verifyToken(token: string): AuthClaims | null {
  try {
    const c = jwt.verify(token, env.JWT_SECRET);
    if (typeof c === "object" && typeof c.sub === "string" && typeof c.role === "string") return c as unknown as AuthClaims;
    return null;
  } catch { return null; }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { auth?: AuthClaims } }
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization ?? "";
  const claims = header.startsWith("Bearer ") ? verifyToken(header.slice(7)) : null;
  if (!claims) return void res.status(401).json({ error: "Unauthorized" });
  req.auth = claims;
  next();
}

export const requireRole = (...roles: Role[]) => (req: Request, res: Response, next: NextFunction) => {
  if (!req.auth || !roles.includes(req.auth.role)) return void res.status(403).json({ error: "Forbidden" });
  next();
};

export const toPublicUser = (u: {
  id: string; role: string; name: string; phone: string | null; email: string | null; rating: number; walletBalance: number;
}): PublicUser => ({ id: u.id, role: u.role as Role, name: u.name, phone: u.phone, email: u.email, rating: u.rating, walletBalance: u.walletBalance });
