import React from 'react'
import ReactDOM from 'react-dom/client'
import Pill from '@/app/components/pill/Pill'
// Pas app.css : la pill est transparente et sans chrome, les styles globaux de
// `body` la casseraient. Elle ne prend que les @font-face.
import '@/app/styles/pill.css'

/**
 * Entrée de la fenêtre de la pill, seule fenêtre ouverte en permanence. Elle a
 * sa propre page pour ne charger ni le routeur, ni l'authentification, ni
 * aucun écran de l'application.
 */
ReactDOM.createRoot(document.getElementById('app') as HTMLElement).render(
  <React.StrictMode>
    <Pill />
  </React.StrictMode>,
)
