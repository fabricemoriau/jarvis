// Sauvegarde et restauration de la clé du coffre-fort JARVIS.
// La clé n'est jamais affichée : seul le conteneur chiffré est écrit.
//
//   node scripts/sauvegarde-cle-coffre.mjs --sauvegarde <fichier.jrv>
//   node scripts/sauvegarde-cle-coffre.mjs --restaure <fichier.jrv> [--force]
//
// Format v1 : magie "JRVBK1" + version + sel(16) + iv(12) + tag(16) + clé chiffrée(32).
// Dérivation scrypt(N=32768, r=8, p=1, 32 octets), chiffrement AES-256-GCM.
// La phrase de passe est demandée en saisie masquée, ou lue dans
// JARVIS_VAULT_BACKUP_PASSPHRASE (tests automatisés uniquement).

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// JARVIS_VAULT_CLE ne sert qu'aux tests : ne jamais la définir en usage réel.
const CLE = path.resolve(process.env.JARVIS_VAULT_CLE || path.join(RACINE, 'data', 'coffre', '.cle'));
const MAGIE = Buffer.from('JRVBK1', 'ascii');
const VERSION = 1;
const LONGUEUR_CLE = 32;
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function usage(message) {
  if (message) console.error(message);
  console.error('Usage :');
  console.error('  node scripts/sauvegarde-cle-coffre.mjs --sauvegarde <fichier.jrv>');
  console.error('  node scripts/sauvegarde-cle-coffre.mjs --restaure <fichier.jrv> [--force]');
  process.exit(2);
}

function saisieMasquee(invite) {
  if (process.env.JARVIS_VAULT_BACKUP_PASSPHRASE) {
    return Promise.resolve(process.env.JARVIS_VAULT_BACKUP_PASSPHRASE);
  }
  if (!process.stdin.isTTY) {
    return Promise.reject(new Error('Aucun terminal : impossible de saisir la phrase de passe masquée.'));
  }
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(invite);
    stdin.resume();
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    let valeur = '';
    const terminer = (erreur, resultat) => {
      stdin.removeListener('data', onData);
      try {
        stdin.setRawMode(false);
      } catch {
        /* déjà rendu */
      }
      stdin.pause();
      process.stdout.write('\n');
      if (erreur) reject(erreur);
      else resolve(resultat);
    };
    const onData = (morceau) => {
      for (const caractere of morceau) {
        if (caractere === '\r' || caractere === '\n') return terminer(null, valeur);
        if (caractere === '\u0003') return terminer(new Error('Saisie annulée.'));
        if (caractere === '\u007f' || caractere === '\b') {
          valeur = valeur.slice(0, -1);
          continue;
        }
        valeur += caractere;
      }
    };
    stdin.on('data', onData);
  });
}

async function phraseDePasse(confirmation) {
  const phrase = await saisieMasquee('Phrase de passe : ');
  if (phrase.length < 12) throw new Error('Phrase de passe trop courte : 12 caractères minimum.');
  if (confirmation) {
    const copie = await saisieMasquee('Répétez la phrase : ');
    if (copie !== phrase) throw new Error('Les deux saisies diffèrent.');
  }
  return phrase;
}

function deriver(phrase, sel) {
  return crypto.scryptSync(phrase, sel, 32, SCRYPT);
}

function empreinte(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function sauvegarder(destination) {
  if (!fs.existsSync(CLE)) throw new Error(`Clé introuvable : ${CLE}`);
  const cle = fs.readFileSync(CLE);
  if (cle.length !== LONGUEUR_CLE) {
    throw new Error(`Taille de clé inattendue (${cle.length} octets au lieu de ${LONGUEUR_CLE}).`);
  }
  if (fs.existsSync(destination)) {
    throw new Error(`Le fichier existe déjà : ${destination}. Choisissez un autre nom.`);
  }
  const phrase = await phraseDePasse(true);
  const sel = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const chiffreur = crypto.createCipheriv('aes-256-gcm', deriver(phrase, sel), iv);
  const corps = Buffer.concat([chiffreur.update(cle), chiffreur.final()]);
  const tag = chiffreur.getAuthTag();
  const conteneur = Buffer.concat([MAGIE, Buffer.from([VERSION]), sel, iv, tag, corps]);

  fs.mkdirSync(path.dirname(path.resolve(destination)), { recursive: true });
  fs.writeFileSync(destination, conteneur, { mode: 0o600 });
  try {
    fs.chmodSync(destination, 0o600);
  } catch {
    /* Windows : contrôle partiel, sans conséquence */
  }
  console.log(`Sauvegarde écrite : ${path.resolve(destination)} (${conteneur.length} octets).`);
  console.log('Empreinte SHA-256 du conteneur :', empreinte(conteneur));
  console.log('Notez la phrase de passe sur papier. Ne la stockez pas avec ce fichier.');
}

async function restaurer(source, force) {
  if (!fs.existsSync(source)) throw new Error(`Sauvegarde introuvable : ${source}`);
  const conteneur = fs.readFileSync(source);
  const entete = 6 + 1 + 16 + 12 + 16;
  if (conteneur.length !== entete + LONGUEUR_CLE) {
    throw new Error(`Fichier invalide : ${conteneur.length} octets, ${entete + LONGUEUR_CLE} attendus.`);
  }
  if (!conteneur.subarray(0, 6).equals(MAGIE)) throw new Error('Signature inconnue : ce fichier n\'est pas une sauvegarde JARVIS.');
  if (conteneur[6] !== VERSION) throw new Error(`Version de sauvegarde non prise en charge : ${conteneur[6]}.`);

  const sel = conteneur.subarray(7, 23);
  const iv = conteneur.subarray(23, 35);
  const tag = conteneur.subarray(35, 51);
  const corps = conteneur.subarray(51);

  if (fs.existsSync(CLE) && !force) {
    throw new Error(`Une clé existe déjà : ${CLE}. Utilisez --force pour la remplacer sciemment.`);
  }

  const phrase = await phraseDePasse(false);
  const dechiffreur = crypto.createDecipheriv('aes-256-gcm', deriver(phrase, sel), iv);
  dechiffreur.setAuthTag(tag);
  let clair;
  try {
    clair = Buffer.concat([dechiffreur.update(corps), dechiffreur.final()]);
  } catch {
    throw new Error('Phrase de passe refusée, ou conteneur altéré : le déchiffrement a échoué.');
  }
  if (clair.length !== LONGUEUR_CLE) throw new Error('Clé déchiffrée de taille inattendue : restauration refusée.');

  fs.mkdirSync(path.dirname(CLE), { recursive: true });
  fs.writeFileSync(CLE, clair, { mode: 0o600 });
  try {
    fs.chmodSync(CLE, 0o600);
  } catch {
    /* Windows : contrôle partiel */
  }
  console.log(`Clé restaurée : ${CLE} (${clair.length} octets).`);
  console.log('Intégrité vérifiée par AES-256-GCM ; aucune donnée de clé affichée.');
}

const args = process.argv.slice(2);
const modeSauvegarde = args.includes('--sauvegarde');
const modeRestauration = args.includes('--restaure');
if (modeSauvegarde === modeRestauration) usage();

const positionnels = args.filter((arg) => !arg.startsWith('--'));
if (positionnels.length !== 1) usage('Il faut indiquer exactement un fichier.');

try {
  if (modeSauvegarde) await sauvegarder(path.resolve(positionnels[0]));
  else await restaurer(path.resolve(positionnels[0]), args.includes('--force'));
} catch (erreur) {
  console.error(`Échec : ${erreur?.message || erreur}`);
  process.exit(1);
}
