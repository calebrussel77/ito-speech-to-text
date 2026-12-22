type Microphone = {
  deviceId: string
  label: string
}

type MicrophoneToRender = {
  title: string
  description?: string
}

async function getAvailableMicrophones(): Promise<Microphone[]> {
  try {
    console.log('Fetching available native microphones...')
    // This now gets the list directly from our Rust binary via the main process
    const deviceNames: string[] = await window.api.invoke(
      'get-native-audio-devices',
    )
    console.log('Available native microphones:', deviceNames)
    // The deviceId and label are the same in this new system
    return deviceNames.map(name => ({
      deviceId: name,
      label: name,
    }))
  } catch (error) {
    console.error('Error getting available native microphones:', error)
    return []
  }
}

const microphoneToRender = (microphone: Microphone): MicrophoneToRender => {
  const label = microphone.label.toLowerCase()

  // Handle default device case
  if (label.includes('default -')) {
    return {
      title: `Auto-detect`,
      description:
        'May connect to Bluetooth earbuds, slowing transcription speed',
    }
  }

  // Handle built-in microphone
  if (label.includes('built-in') || label.includes('macbook pro microphone')) {
    return {
      title: 'Built-in mic (recommended)',
    }
  }

  // Default case - return original label
  return {
    title: microphone.label,
  }
}

export { getAvailableMicrophones, microphoneToRender }

export type { Microphone, MicrophoneToRender }
