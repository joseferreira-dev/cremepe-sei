export class AppError extends Error {
  constructor(
    public statusCode: number,
    message: string
  ) {
    super(message);
    this.name = "AppError";
  }
}

export function errorHandler(
  err: Error,
  _req: any,
  res: any,
  _next: any
): void {
  console.error("[ERROR]", err.message);

  if (err instanceof AppError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }

  // Multer: limite de tamanho → 413; fileFilter rejeitou o tipo → 400
  // (antes ambos viravam 500 genérico, contradizendo a doc de limites).
  const mul = err as any;
  if (mul?.name === "MulterError") {
    const tamanho = mul.code === "LIMIT_FILE_SIZE";
    res
      .status(tamanho ? 413 : 400)
      .json({ error: tamanho ? "Arquivo excede o limite de 50 MB." : `Upload inválido: ${mul.message}` });
    return;
  }
  if (typeof err.message === "string" && err.message.startsWith("Tipo de arquivo não suportado")) {
    res.status(400).json({ error: err.message });
    return;
  }

  res.status(500).json({ error: "Erro interno do servidor." });
}
