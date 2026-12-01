'use client'

// Opens the Messages app (iPhone / Mac) with the client's number and a ready
// message that includes their private portal link. Carlos presses send himself
// from his own number — nothing is sent automatically, and there's no texting
// service or cost. The client taps the link and can review/sign on their page,
// so even a walk-in with a phone but no email gets a documented, signed record.

import { useState } from 'react'
import { MessageSquare, Loader2, X, Copy, Check, Phone } from 'lucide-react'
import { adminFetch } from '@/lib/admin-api'
import { useToast } from './Toast'

type DocType = 'estimate' | 'contract' | 'invoice'

// The composed message depends on the document type and the action the client
// should take. {n} is the document number (dropped when absent).
const MESSAGE: Record<DocType, { withNum: string; noNum: string }> = {
  estimate: {
    withNum: 'Here is your estimate {n} from CR Home Pros. You can review it and approve it here:',
    noNum: 'Here is your estimate from CR Home Pros. You can review it and approve it here:',
  },
  contract: {
    withNum: 'Here is your contract {n} from CR Home Pros. You can review it and sign it here:',
    noNum: 'Here is your contract from CR Home Pros. You can review it and sign it here:',
  },
  invoice: {
    withNum: 'Here is your invoice {n} from CR Home Pros. You can view it and the payment details here:',
    noNum: 'Here is your invoice from CR Home Pros. You can view it and the payment details here:',
  },
}

/** Normalize a phone to the sms: digits form; keep a leading + if present. */
function smsNumber(raw: string): string {
  const trimmed = (raw || '').trim()
  const plus = trimmed.startsWith('+')
  const digits = trimmed.replace(/[^\d]/g, '')
  return plus ? `+${digits}` : digits
}

export function TextToClientButton({
  email, phone, name, docType, docNumber, label, className, onSent,
}: {
  email?: string
  phone?: string
  name?: string
  docType: DocType
  docNumber?: string
  label?: string
  className?: string
  /** Called after the Messages app is opened, so the caller can log "texted"
   *  and, for a walk-in contract, mark it ready to sign. */
  onSent?: () => void | Promise<void>
}) {
  const toast = useToast()
  const [loading, setLoading] = useState(false)
  const [ready, setReady] = useState<{ num: string; body: string } | null>(null) // desktop fallback panel

  const openSms = (num: string, body: string) => {
    // sms:NUMBER?body=... opens Messages pre-filled on a phone. Fire it via a real
    // anchor click so the body survives inside the installed Home Screen app.
    const href = `sms:${num}?body=${encodeURIComponent(body)}`
    const a = document.createElement('a')
    a.href = href
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    setTimeout(() => a.remove(), 0)
  }

  const go = async () => {
    const num = smsNumber(phone || '')
    if (!num || num.replace(/\D/g, '').length < 10) {
      toast("Add the client's mobile number to the document first.", 'error')
      return
    }
    setLoading(true)
    try {
      const res = await adminFetch('/api/admin/client-link', { email, name, phone })
      const data = await res.json()
      if (!res.ok || !data.url) throw new Error(data.error || 'No link')
      const greeting = name ? `Hi ${name.split(' ')[0]}, ` : ''
      const tpl = docNumber ? MESSAGE[docType].withNum.replace('{n}', docNumber) : MESSAGE[docType].noNum
      const body = `${greeting}${tpl} ${data.url}`

      // On a phone, sms: prefill is reliable (iPhone confirmed working) — open it
      // directly. On a Mac/desktop, the sms: scheme is flaky (older macOS often
      // opens Messages with nothing filled in), so we show a panel with the number
      // and the message to copy, and still try to open Messages as a convenience.
      const ua = navigator.userAgent || ''
      const isPhone = /iPhone|iPod|Android.*Mobile/i.test(ua)

      // Always put the message on the clipboard as a safety net.
      try { await navigator.clipboard?.writeText(body) } catch { /* not critical */ }

      if (isPhone) {
        openSms(num, body)
        toast('Messages is opening. If the text is empty, paste — the message is copied.')
      } else {
        openSms(num, body)      // best effort; may open Messages empty on a Mac
        setReady({ num, body }) // the reliable path: copy number + message by hand
      }

      if (onSent) await onSent()
    } catch (e) {
      toast(e instanceof Error && e.message !== 'No link' ? e.message : 'The link could not be built.', 'error')
    }
    setLoading(false)
  }

  return (
    <>
      <button
        onClick={go}
        disabled={loading}
        className={className || 'flex items-center gap-2 px-5 py-3 rounded-xl bg-sky-600 text-white font-medium hover:bg-sky-700 text-sm disabled:opacity-50'}
      >
        {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <MessageSquare className="w-4 h-4" />} {label || 'Text to client'}
      </button>

      {ready && <TextReadyPanel {...ready} name={name} onClose={() => setReady(null)} />}
    </>
  )
}

/** Desktop fallback: Messages on a Mac often opens empty from an sms: link, so
 *  show the number and the message with copy buttons. Carlos pastes both. */
function TextReadyPanel({ num, body, name, onClose }: { num: string; body: string; name?: string; onClose: () => void }) {
  const display = num.startsWith('+') ? num : num.replace(/(\d{3})(\d{3})(\d{4})/, '($1) $2-$3')
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="w-full max-w-md rounded-2xl bg-slate-900 border border-white/20 p-5" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-3">
          <h3 className="text-white font-bold text-lg flex items-center gap-2"><MessageSquare className="w-5 h-5 text-sky-400" /> Text {name ? name.split(' ')[0] : 'the client'}</h3>
          <button onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-white hover:bg-white/10"><X className="w-5 h-5" /></button>
        </div>
        <p className="text-sm text-white/80 mb-4">Messages should have opened. If it&apos;s empty, copy these in:</p>

        <CopyField label="Phone number" value={display} copyValue={num} icon={<Phone className="w-4 h-4" />} />
        <CopyField label="Message" value={body} multiline icon={<MessageSquare className="w-4 h-4" />} />

        <p className="text-xs text-white/60 mt-4">On your iPhone this fills in automatically. On a Mac, paste the message and type (or paste) the number into a new message in the Messages app.</p>
      </div>
    </div>
  )
}

function CopyField({ label, value, copyValue, multiline, icon }: { label: string; value: string; copyValue?: string; multiline?: boolean; icon: React.ReactNode }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText(copyValue ?? value); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch { /* ignore */ }
  }
  return (
    <div className="mb-3">
      <label className="text-xs font-semibold text-white/70 flex items-center gap-1.5 mb-1">{icon} {label}</label>
      <div className="flex items-stretch gap-2">
        <div className={`flex-1 bg-slate-800 border border-white/20 rounded-lg px-3 py-2 text-white text-sm ${multiline ? 'whitespace-pre-wrap break-words' : 'truncate'}`}>{value}</div>
        <button onClick={copy} className={`flex-shrink-0 px-3 rounded-lg text-sm font-semibold flex items-center gap-1.5 ${copied ? 'bg-green-700 text-white' : 'bg-sky-600 text-white hover:bg-sky-700'}`}>
          {copied ? <><Check className="w-4 h-4" /> Copied</> : <><Copy className="w-4 h-4" /> Copy</>}
        </button>
      </div>
    </div>
  )
}
