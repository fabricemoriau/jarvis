import fs from 'fs';
import path from 'path';

/**
 * Écriture JSON atomique et lisible : fichier temporaire dans le même dossier,
 * permissions 0600, renommage final. Un fichier corrompu est mis de côté au lieu
 * d'être écrasé silencieusement.
 */
export class AtomicJsonStore<T> {
  constructor(
    private readonly filePath: string,
    private readonly makeDefault: () => T,
  ) {}

  get path(): string {
    return this.filePath;
  }

  load(): T {
    try {
      if (!fs.existsSync(this.filePath)) return this.makeDefault();
      const raw = fs.readFileSync(this.filePath, 'utf-8').replace(/^\uFEFF/, '');
      if (!raw.trim()) return this.makeDefault();
      return JSON.parse(raw) as T;
    } catch (error: any) {
      this.quarantineCorruptFile(error);
      return this.makeDefault();
    }
  }

  save(data: T): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
      if (process.platform !== 'win32') {
        try {
          fs.chmodSync(tmp, 0o600);
        } catch {
          /* permissions best effort */
        }
      }
      fs.renameSync(tmp, this.filePath);
    } catch (error) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        /* rien à nettoyer */
      }
      throw error;
    }
  }

  private quarantineCorruptFile(error: any): void {
    try {
      const target = `${this.filePath}.corrupt-${Date.now()}`;
      fs.renameSync(this.filePath, target);
      console.warn(
        `[JARVIS] Fichier d'état illisible mis de côté (${path.basename(this.filePath)} → ${path.basename(target)}) :`,
        error?.message || error,
      );
    } catch {
      console.warn(`[JARVIS] Fichier d'état illisible (${path.basename(this.filePath)}), valeurs par défaut utilisées.`);
    }
  }
}

const SECRET_PATTERNS: RegExp[] = [
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(sk|rk|pk|gsk|xai|hf|ghp|gho|glpat)[-_][A-Za-z0-9_-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bAQ\.[0-9A-Za-z._-]{20,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g,
  /\b(api[_-]?key|token|secret|password|passwd|pwd)\s*[:=]\s*[^\s,;'"]{6,}/gi,
];

/**
 * Masque les secrets connus (valeurs des variables d'environnement sensibles)
 * puis les motifs de jetons usuels. Utilisé avant journalisation ou audit.
 */
export function redactSecrets(input: unknown, knownSecrets: string[] = []): string {
  let text = String(input ?? '');
  for (const secret of knownSecrets) {
    const value = String(secret || '').trim();
    if (value.length >= 6) text = text.split(value).join('***');
  }
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (match) => {
      const prefix = match.match(/^[A-Za-z]+\s+/)?.[0] || '';
      return prefix ? `${prefix}***` : '***';
    });
  }
  return text;
}

/** Liste les valeurs secrètes présentes dans l'environnement, sans jamais les exposer. */
export function knownSecretValues(env: Record<string, string | undefined>): string[] {
  const values: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (!value) continue;
    if (/(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i.test(key) && String(value).trim().length >= 6) {
      values.push(String(value).trim());
    }
  }
  return values;
}
