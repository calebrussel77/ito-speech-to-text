import { powerSaveBlocker } from 'electron'

let powerSaveBlockerId: number | null = null

// App Nap est un mécanisme de macOS : l'app entière doit s'en protéger. Sous
// Windows, le même appel empêche la machine de se mettre en veille, et n'a de
// sens que pendant un travail, cf. `keepAwake`.
export function preventAppNap() {
  if (process.platform === 'darwin') startBlocker()
}

// Allow the system to sleep again
export function allowAppNap() {
  if (powerSaveBlockerId !== null) {
    powerSaveBlocker.stop(powerSaveBlockerId)
    powerSaveBlockerId = null
  }
}

function startBlocker() {
  if (powerSaveBlockerId === null) {
    powerSaveBlockerId = powerSaveBlocker.start('prevent-app-suspension')
  }
}

const ongoing = new Set<string>()

/** Empêche la mise en veille tant que `task` (dictée, import) est en cours. */
export function keepAwake(task: string, active: boolean) {
  if (active) {
    ongoing.add(task)
    startBlocker()
    return
  }
  ongoing.delete(task)
  if (ongoing.size === 0 && process.platform !== 'darwin') allowAppNap()
}

/** Un travail est en cours : rien de ce qu'il affiche ne doit être libéré. */
export const isWorking = () => ongoing.size > 0
