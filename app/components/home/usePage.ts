import { useEffect, useState, type ComponentType } from 'react'

/**
 * Les pages autres que l'accueil, chacune dans son propre fichier : la fenêtre
 * s'ouvre sur l'accueil sans attendre l'éditeur de modes ni la grille des
 * notes, et les charge juste après.
 *
 * Pas de `React.lazy` : il laisse le panneau vide 300 ms à la première visite
 * de chaque page, même déjà chargée.
 */
const loaders = {
  modes: () => import('./contents/ModesContent'),
  models: () => import('./contents/settings/ModelsSettingsContent'),
  dictionary: () => import('./contents/DictionaryContent'),
  notes: () => import('./contents/NotesContent'),
  settings: () => import('./contents/SettingsContent'),
  about: () => import('./contents/AboutContent'),
}

type LazyPage = keyof typeof loaders
const loaded: Partial<Record<LazyPage, ComponentType>> = {}

async function loadPage(page: LazyPage) {
  loaded[page] ??= (await loaders[page]()).default
}

const isLazyPage = (page: string): page is LazyPage => page in loaders

/** Le composant de la page, ou null pour l'accueil et le temps d'un chargement. */
export function usePage(page: string): ComponentType | null {
  const [, setLoadedPage] = useState('')

  useEffect(() => {
    if (!isLazyPage(page) || loaded[page]) return
    loadPage(page)
      .then(() => setLoadedPage(page))
      .catch(error => console.error(`Failed to load page "${page}":`, error))
  }, [page])

  useEffect(() => {
    const idle = requestIdleCallback(
      () => {
        for (const name of Object.keys(loaders)) {
          if (isLazyPage(name)) loadPage(name).catch(() => {})
        }
      },
      { timeout: 1000 },
    )
    return () => cancelIdleCallback(idle)
  }, [])

  return isLazyPage(page) ? (loaded[page] ?? null) : null
}
