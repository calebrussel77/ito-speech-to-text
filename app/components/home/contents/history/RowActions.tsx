import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Download, Trash } from '@mynaui/icons-react'
import type { Interaction } from '@/lib/main/sqlite/models'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/app/components/ui/tooltip'
import { downloadInteractionAudio } from './downloadInteractionAudio'

const COPIED_FEEDBACK_MS = 2000

const CopyButton = ({ text }: { text: string }) => {
  const [copied, setCopied] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTooltipOpen(true)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        setCopied(false)
        setTooltipOpen(false)
      }, COPIED_FEEDBACK_MS)
    } catch (error) {
      console.error('Failed to copy text:', error)
    }
  }

  return (
    <Tooltip
      open={tooltipOpen}
      // Tant que « Copied » s'affiche, c'est la minuterie qui ferme la bulle.
      onOpenChange={open => setTooltipOpen(open || copied)}
    >
      <TooltipTrigger asChild>
        <button
          className={`p-1.5 hover:bg-secondary rounded transition-colors cursor-pointer ${
            copied
              ? 'text-foreground'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={copy}
        >
          {copied ? (
            <Check className="w-4 h-4" />
          ) : (
            <Copy className="w-4 h-4" />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={5}>
        {copied ? 'Copied 🎉' : 'Copy'}
      </TooltipContent>
    </Tooltip>
  )
}

interface RowActionsProps {
  interaction: Interaction
  /** Null quand il n'y a rien à copier : erreur, ou vue Speakers. */
  copyText: string | null
  onDelete: (id: string) => void
}

/** Les boutons d'une ligne, visibles au survol. */
export default function RowActions({
  interaction,
  copyText,
  onDelete,
}: RowActionsProps) {
  return (
    <div className="flex items-center gap-2 pt-0.5 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
      {copyText !== null && <CopyButton text={copyText} />}

      {interaction.raw_audio && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              className="p-1.5 hover:bg-secondary rounded transition-colors cursor-pointer text-muted-foreground hover:text-foreground"
              onClick={() => downloadInteractionAudio(interaction)}
            >
              <Download className="w-4 h-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={5}>
            Download audio
          </TooltipContent>
        </Tooltip>
      )}

      <Tooltip>
        <TooltipTrigger asChild>
          <button
            className="p-1.5 hover:bg-destructive/10 rounded transition-colors cursor-pointer text-destructive/80 hover:text-destructive"
            onClick={() => onDelete(interaction.id)}
          >
            <Trash className="w-4 h-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={5}>
          Delete transcription
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
