import appIcon from '@/resources/build/icon.png'
import HomeKit from '@/app/components/home/HomeKit'
import {
  STEP_NAMES,
  STEP_NAMES_ARRAY,
  useOnboardingStore,
} from '@/app/store/useOnboardingStore'
import { useAuth } from '@/app/components/auth/useAuth'
import { WindowContextProvider } from '@/lib/window'
import { Auth0Provider } from '@/app/components/auth/Auth0Provider'
import { lazy, Suspense, useEffect } from 'react'
import { IPC_EVENTS, InteractionSoundPlayPayload } from '@/lib/types/ipc'
import { playInteractionSoundPayload } from './utils/interactionSoundPlayer'

// L'onboarding ne sert qu'une fois : il n'est chargé que s'il s'affiche.
const WelcomeKit = lazy(() => import('@/app/components/welcome/WelcomeKit'))

const MainApp = () => {
  const { onboardingCompleted, onboardingStep } = useOnboardingStore()
  const { isAuthenticated } = useAuth()

  useEffect(() => {
    const unsubscribeInteractionSound = window.api.on(
      IPC_EVENTS.INTERACTION_SOUND_PLAY,
      (payload: InteractionSoundPlayPayload) => {
        void playInteractionSoundPayload(payload)
      },
    )

    return () => {
      unsubscribeInteractionSound()
    }
  }, [])

  const onboardingSetupCompleted =
    onboardingStep >= STEP_NAMES_ARRAY.indexOf(STEP_NAMES.TRY_IT_OUT)

  const shouldEnableShortcutGlobally =
    onboardingCompleted || onboardingSetupCompleted

  // If authenticated and onboarding completed, show main app
  if (isAuthenticated && onboardingCompleted) {
    window.api.send(
      'electron-store-set',
      'settings.isShortcutGloballyEnabled',
      shouldEnableShortcutGlobally,
    )
    return <HomeKit />
  }

  // If authenticated but onboarding not completed, continue onboarding
  window.api.send(
    'electron-store-set',
    'settings.isShortcutGloballyEnabled',
    shouldEnableShortcutGlobally,
  )
  return (
    <Suspense fallback={null}>
      <WelcomeKit />
    </Suspense>
  )
}

export default function App() {
  return (
    <Auth0Provider>
      <WindowContextProvider titlebar={{ title: 'Ito', icon: appIcon }}>
        <MainApp />
      </WindowContextProvider>
    </Auth0Provider>
  )
}
