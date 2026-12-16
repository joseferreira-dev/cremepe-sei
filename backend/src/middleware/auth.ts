import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { prisma } from "../db/prisma.js";

export interface AuthUser {
  userId: string;
  email: string;
  role: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export async function authMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const header = req.headers.authorization;

  if (!header || !header.startsWith("Bearer ")) {
    res.status(401).json({ error: "Token de autenticação não fornecido." });
    return;
  }

  const token = header.slice(7);

  let payload: AuthUser;
  try {
    payload = jwt.verify(token, env.JWT_SECRET) as AuthUser;
  } catch {
    res.status(401).json({ error: "Token inválido ou expirado." });
    return;
  }

  // Revalida no banco: o payload do token vale 24h e pode estar desatualizado
  // (usuário desativado, excluído ou rebaixado). O role servido às rotas é o do
  // banco — nunca o embutido no token.
  try {
    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { id: true, email: true, role: true, active: true },
    });
    if (!user || !user.active) {
      res.status(401).json({ error: "Token inválido ou expirado." });
      return;
    }
    req.user = { userId: user.id, email: user.email, role: user.role };
    next();
  } catch (err) {
    next(err);
  }
}

export function adminOnly(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!req.user || req.user.role !== "admin") {
    res.status(403).json({ error: "Acesso restrito a administradores." });
    return;
  }
  next();
}
