import { app } from 'electron'

/**
 * Une seule instance d'Ito par profil. À importer en tête de `main.ts`, avant
 * tout le reste : une seconde instance ouvrait la base, le micro et ses
 * propres fenêtres pendant trois secondes avant de découvrir qu'elle était de
 * trop, et c'est ce que déclenche un clic sur l'icône quand Ito tourne déjà.
 */

const RETRY_DELAY_MS = 500
const RETRIES = 6

/**
 * Une instance qui se ferme garde le verrou une à deux secondes. Relancer Ito
 * juste après l'avoir quitté échouait alors sans un mot : on insiste donc, en
 * le signalant pour qu'une instance bien vivante ne réagisse qu'une fois.
 */
function acquireLock(): boolean {
  if (app.requestSingleInstanceLock({ retry: false })) return true
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_DELAY_MS)
    if (app.requestSingleInstanceLock({ retry: true })) return true
  }
  return false
}

if (!acquireLock()) process.exit(0)

type Listener = (commandLine: string[]) => void
let listener: Listener | null = null
// Un lien ou un clic arrivé pendant le démarrage attend qu'on puisse y répondre.
let waiting: string[][] = []

app.on('second-instance', (_event, commandLine, _directory, data) => {
  if ((data as { retry?: boolean } | null)?.retry) return
  if (listener) listener(commandLine)
  else waiting.push(commandLine)
})

/** Appelé quand quelqu'un relance Ito, ou ouvre un lien qui lui est destiné. */
export function onSecondInstance(callback: Listener) {
  listener = callback
  waiting.forEach(callback)
  waiting = []
}
