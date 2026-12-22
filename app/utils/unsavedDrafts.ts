type TextField = HTMLInputElement | HTMLTextAreaElement

/**
 * Sait si la page contient un texte tapé (ou dicté) et pas encore enregistré.
 *
 * Fermer la fenêtre libère sa page au bout d'un moment, et ce texte n'existe
 * que là. Le processus principal pose donc la question avant de la libérer,
 * cf. `releaseMainWindow` dans lib/main/app.ts. Les champs qui s'enregistrent
 * d'eux-mêmes portent `data-autosaves`.
 */
export function trackUnsavedDrafts() {
  const typed = new Set<TextField>()

  document.addEventListener(
    'input',
    event => {
      const field = event.target
      if (
        field instanceof HTMLTextAreaElement ||
        (field instanceof HTMLInputElement &&
          !['checkbox', 'radio', 'range'].includes(field.type))
      ) {
        if (!('autosaves' in field.dataset)) typed.add(field)
      }
    },
    true,
  )

  window.hasUnsavedDraft = () => {
    for (const field of typed) {
      if (!field.isConnected) typed.delete(field)
    }
    return [...typed].some(field => field.value.trim() !== '')
  }
}
