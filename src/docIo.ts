/**
 * Document I/O helpers — bridge desktop paths and Android SAF content:// URIs
 * into filesystem paths MuPDF can open.
 */
import { basename, appCacheDir, join } from "@tauri-apps/api/path";
import { copyFile, exists, mkdir, readFile, writeFile } from "@tauri-apps/plugin-fs";

export function isUriPath(path: string): boolean {
  return /^(content|file):\/\//i.test(path);
}

export function isContentUri(path: string): boolean {
  return /^content:\/\//i.test(path);
}

/** True when Save must go through SAF / URI write-back rather than POSIX overwrite. */
export function needsUriExport(saveTarget: string | null): boolean {
  return !!saveTarget && isUriPath(saveTarget);
}

function safeStamp(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

async function ensureWorkDir(): Promise<string> {
  const cache = await appCacheDir();
  const work = await join(cache, "work");
  if (!(await exists(work))) {
    await mkdir(work, { recursive: true });
  }
  return work;
}

/**
 * Copy a picker result (path or content://) into app cache so MuPDF can open it.
 * Returns the working filesystem path.
 */
export async function materializeForEdit(picked: string): Promise<string> {
  if (!picked) {
    throw new Error("empty document path");
  }
  if (!isUriPath(picked)) {
    // Desktop absolute path — MuPDF opens it directly.
    return picked;
  }

  const work = await ensureWorkDir();
  let name = "document.pdf";
  try {
    const base = await basename(picked);
    if (base && /\.pdf$/i.test(base)) name = base;
  } catch {
    /* content URIs often have no useful basename */
  }
  const dest = await join(work, `open-${safeStamp()}-${name}`);
  // plugin-fs reads content:// / file:// on Android; write absolute cache path.
  const bytes = await readFile(picked);
  await writeFile(dest, bytes);
  return dest;
}

/**
 * Persist working PDF bytes to a Save/Save As destination (path or content URI).
 */
export async function exportWorkingCopy(
  workPath: string,
  dest: string,
): Promise<void> {
  if (!dest) {
    throw new Error("empty save destination");
  }
  if (workPath === dest) {
    return;
  }
  if (isUriPath(dest) || isUriPath(workPath)) {
    const bytes = await readFile(workPath);
    await writeFile(dest, bytes);
    return;
  }
  try {
    await copyFile(workPath, dest);
  } catch {
    // Fallback when copyFile scopes differ — byte write still works for open paths.
    const bytes = await readFile(workPath);
    await writeFile(dest, bytes);
  }
}

/** Materialize a list of image picker results for images→PDF. */
export async function materializeImages(paths: string[]): Promise<string[]> {
  const out: string[] = [];
  let work: string | null = null;
  for (const p of paths) {
    if (!isUriPath(p)) {
      out.push(p);
      continue;
    }
    if (!work) work = await ensureWorkDir();
    let ext = "img";
    try {
      const base = await basename(p);
      const m = /\.([a-z0-9]+)$/i.exec(base);
      if (m) ext = m[1]!.toLowerCase();
    } catch {
      /* ignore */
    }
    const dest = await join(work, `img-${safeStamp()}.${ext}`);
    const bytes = await readFile(p);
    await writeFile(dest, bytes);
    out.push(dest);
  }
  return out;
}
