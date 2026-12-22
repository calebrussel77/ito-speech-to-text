import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './app'
import { trackUnsavedDrafts } from './utils/unsavedDrafts'
import '@/app/styles/app.css'

trackUnsavedDrafts()

ReactDOM.createRoot(document.getElementById('app') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
