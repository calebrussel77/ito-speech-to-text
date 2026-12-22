import type { Interaction } from '@/lib/main/sqlite/models'
import { createStereo48kWavFromMonoPCM } from '@/app/utils/audioUtils'

/** Enregistre l'audio d'une dictée en WAV, daté au format YYYYMMDD_HHMMSS. */
export function downloadInteractionAudio(interaction: Interaction) {
  if (!interaction.raw_audio) return
  try {
    const wavBuffer = createStereo48kWavFromMonoPCM(
      new Uint8Array(interaction.raw_audio),
      interaction.sample_rate || 16000,
      48000,
    )
    const audioUrl = URL.createObjectURL(
      new Blob([wavBuffer], { type: 'audio/wav' }),
    )
    const timestamp = new Date(interaction.created_at)
      .toISOString()
      .replace(/[-:]/g, '')
      .replace('T', '_')
      .slice(0, 15)

    const link = document.createElement('a')
    link.href = audioUrl
    link.download = `ito-recording-${timestamp}.wav`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(audioUrl)
  } catch (error) {
    console.error('Failed to download audio:', error)
  }
}
