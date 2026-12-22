import { useEffect, useState } from 'react'
import { AudioBars } from './AudioBars'

const BAR_UPDATE_INTERVAL = 64

/**
 * Les barres pendant la dictée. Elles écoutent elles-mêmes le niveau sonore :
 * tenu par la pill, chaque échantillon la redessinait en entier et réabonnait
 * tous ses écouteurs, quinze fois par seconde.
 */
export const LiveAudioBars = ({ barColor }: { barColor: string }) => {
  const [volumes, setVolumes] = useState<number[]>([])

  useEffect(() => {
    let lastUpdate = 0
    return window.api.on('volume-update', (volume: number) => {
      const now = Date.now()
      if (now - lastUpdate < BAR_UPDATE_INTERVAL) return
      lastUpdate = now
      // Un tableau neuf à chaque échantillon : c'est lui qui bat la mesure des
      // barres, même quand deux niveaux de suite sont égaux.
      setVolumes([volume])
    })
  }, [])

  return <AudioBars volumeHistory={volumes} barColor={barColor} />
}
