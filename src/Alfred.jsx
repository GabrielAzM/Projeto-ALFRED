import { useState, useEffect, useRef } from 'react'

const N8N_WEBHOOK_URL = 'https://zylosys.app.n8n.cloud/webhook/alfred'
const SESSION_ID = 'sr-wayne-001' // mesma sessão = Alfred lembra o contexto (memória vive no n8n)

const META = {
  inactive: { label: 'clique para ativar',           color: '#2A2018' },
  idle:     { label: '— à sua espera, Sr. Wayne —', color: '#5C4D30' },
  listening:{ label: '— ouvindo —',                 color: '#C9A84C' },
  thinking: { label: '— processando —',             color: '#4A6A8C' },
  speaking: { label: '— respondendo —',             color: '#5A7A4A' },
}

export default function Alfred() {
  const [phase,    setPhase]    = useState('inactive')
  const [transcript, setTx]    = useState('')
  const [reply,    setReply]   = useState('')
  const [history,  setHistory] = useState([])
  const [showLog,  setShowLog] = useState(false)
  const [typeMode, setTypeMode]= useState(false)
  const [typed,    setTyped]   = useState('')
  const [notice,   setNotice]  = useState('')
  const [tick,     setTick]    = useState(0)
  const [micLabel, setMicLabel]= useState('')

  const phaseRef    = useRef('inactive')
  const histRef     = useRef([])
  const lastClapRef = useRef(0)
  const audioCtxRef = useRef(null)
  const keyListenerRef = useRef(null)

  const setP = (p) => { phaseRef.current = p; setPhase(p) }
  useEffect(() => { histRef.current = history }, [history])

  // Animação do orbe
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 40)
    return () => clearInterval(id)
  }, [])

  // Título da aba
  useEffect(() => {
    const titles = {
      inactive: 'Alfred',
      idle:     'Alfred · em espera',
      listening:'Alfred · 🎙 ouvindo',
      thinking: 'Alfred · processando',
      speaking: 'Alfred · 🔊 respondendo',
    }
    document.title = titles[phase] || 'Alfred'
  }, [phase])

  // Cleanup
  useEffect(() => () => {
    speechSynthesis.cancel()
    if (audioCtxRef.current?.state !== 'closed') audioCtxRef.current?.close().catch(() => {})
    if (keyListenerRef.current) document.removeEventListener('keydown', keyListenerRef.current)
  }, [])

  // ── FALA ──────────────────────────────────────────────────────────────────────
  const speak = (text, asResponse = true) => {
    if (asResponse) setP('speaking')
    speechSynthesis.cancel()
    const u = new SpeechSynthesisUtterance(text)
    u.rate = 0.87; u.pitch = 0.85; u.lang = 'pt-BR'

    const pickVoice = () => {
      const vs = speechSynthesis.getVoices()
      const v = vs.find(x => x.lang === 'pt-BR' && x.localService)
             || vs.find(x => x.lang?.startsWith('pt'))
      if (v) u.voice = v
    }
    speechSynthesis.getVoices().length ? pickVoice() : (speechSynthesis.onvoiceschanged = pickVoice)

    if (asResponse) {
      u.onend  = () => { setP('idle'); setTx('') }
      u.onerror = () => setP('idle')
    }
    speechSynthesis.speak(u)
  }

  // ── ALFRED NO N8N (webhook → AI Agent → Gemini, com memória no próprio n8n) ──
  const askAlfred = async (text) => {
    setP('thinking')
    histRef.current = [...histRef.current, { role: 'user', content: text }]
    setHistory(histRef.current)

    try {
      const r = await fetch(N8N_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, sessionId: SESSION_ID }),
      })

      if (r.status === 404) {
        setNotice('Workflow não encontrado ou inativo. Abra o n8n e clique em "Active" no topo.')
        setP('idle'); return
      }
      if (!r.ok) {
        setNotice(`Erro ${r.status} — verifique a credencial do Gemini no node "Gemini Model" no n8n.`)
        setP('idle'); return
      }

      const d = await r.json()
      const ans = d?.reply
      if (!ans) {
        setNotice('O n8n respondeu sem texto — confira a execução no painel do workflow.')
        setP('idle'); return
      }

      setReply(ans)
      histRef.current = [...histRef.current, { role: 'model', content: ans }]
      setHistory(histRef.current)
      speak(ans)
    } catch {
      setNotice('Falha de rede ao chamar o webhook do n8n. Confira a URL e sua conexão.')
      setP('idle')
    }
  }

  // ── RECONHECIMENTO DE VOZ ─────────────────────────────────────────────────────
  const startListening = () => {
    if (phaseRef.current !== 'idle') return
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SR) {
      setTypeMode(true)
      setNotice('Use Chrome ou Edge para reconhecimento de voz.')
      return
    }
    setP('listening')
    setTx('')
    const r = new SR()
    r.lang = 'pt-BR'; r.continuous = false; r.interimResults = true

    r.onresult = (e) => {
      const res = e.results[e.results.length - 1]
      setTx(res[0].transcript)
      if (res.isFinal) askAlfred(res[0].transcript)
    }
    r.onerror = () => setP('idle')
    r.onend   = () => { if (phaseRef.current === 'listening') setP('idle') }
    r.start()
  }

  // ── ATIVAR (microfone + detecção de palmas + tecla Espaço) ────────────────────
  const activate = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      setMicLabel(stream.getAudioTracks()[0]?.label || 'dispositivo padrão (sem nome)')
      const Ctx    = window.AudioContext || window.webkitAudioContext
      const ctx    = new Ctx()
      if (ctx.state === 'suspended') await ctx.resume()

      const an = ctx.createAnalyser()
      an.fftSize = 512; an.smoothingTimeConstant = 0.15
      ctx.createMediaStreamSource(stream).connect(an)
      audioCtxRef.current = ctx

      const buf = new Uint8Array(an.frequencyBinCount)
      let prev = 0, avg = 12, cool = false

      const loop = () => {
        if (ctx.state === 'closed') return
        an.getByteFrequencyData(buf)

        // Foco nas frequências onde palmas vivem (≈1–8 kHz)
        const s   = Math.floor(buf.length * 0.08)
        const end = Math.floor(buf.length * 0.50)
        const vol = buf.slice(s, end).reduce((a, b) => a + b, 0) / (end - s)
        avg = avg * 0.97 + vol * 0.03

        // Spike súbito acima do ruído ambiente = palma
        if (
          vol > Math.max(avg * 2.6, 28) &&
          prev < avg * 0.6 &&
          !cool &&
          phaseRef.current === 'idle'
        ) {
          cool = true
          setTimeout(() => { cool = false }, 220)

          const now = Date.now()
          const dt  = now - lastClapRef.current

          if (dt < 700 && dt > 60) {
            // ✅ DUPLA PALMA detectada
            lastClapRef.current = 0
            startListening()
          } else {
            lastClapRef.current = now
          }
        }
        prev = vol
        requestAnimationFrame(loop)
      }
      loop()

      // Tecla Espaço como atalho alternativo
      const onKey = (e) => {
        if (e.code === 'Space' && e.target === document.body) {
          e.preventDefault()
          startListening()
        }
      }
      document.addEventListener('keydown', onKey)
      keyListenerRef.current = onKey

      setP('idle')
      const welcome = 'Alfred à postos, Sr. Wayne. Bata palmas duas vezes para me chamar.'
      setReply(welcome)
      setTimeout(() => speak(welcome, false), 500)
    } catch {
      setNotice('Permissão de microfone negada. Clique em 🔒 no endereço do Chrome e permita o microfone.')
      setTypeMode(true)
    }
  }

  // ── TEXTO ─────────────────────────────────────────────────────────────────────
  const sendTyped = () => {
    if (!typed.trim()) return
    const t = typed.trim()
    setTyped(''); setTx(t); askAlfred(t)
  }

  // ── VISUAL ───────────────────────────────────────────────────────────────────
  const meta  = META[phase] || META.idle
  const col   = meta.color
  const angle = tick * 0.18
  const scale = phase === 'listening' ? 1 + Math.sin(angle) * 0.065
              : phase === 'speaking'  ? 1 + Math.sin(angle * 0.7) * 0.04
              :                         1 + Math.sin(angle * 0.2) * 0.012
  const glow  = phase === 'listening' ? 38
              : phase === 'speaking'  ? 20
              : phase === 'idle'      ? 9 : 14

  return (
    <>
      <style>{`
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
        html, body { height: 100%; background: #070508; }

        @keyframes ring {
          0%   { transform: scale(1);   opacity: .32; }
          100% { transform: scale(2.2); opacity: 0;   }
        }
        @keyframes spin { to { transform: rotate(360deg); } }
        @keyframes rise {
          from { opacity: 0; transform: translateY(8px); }
          to   { opacity: 1; transform: none; }
        }

        ::-webkit-scrollbar { width: 3px; }
        ::-webkit-scrollbar-thumb { background: #1E180C; border-radius: 2px; }

        .alf-ctrl {
          background: none; border: none; color: #2C2018; font-size: 10px;
          letter-spacing: .18em; text-transform: uppercase; cursor: pointer;
          font-family: sans-serif; padding: 0; transition: color .2s;
        }
        .alf-ctrl:hover { color: #7A6040; }

        .alf-input {
          flex: 1; background: rgba(255,255,255,.03);
          border: 1px solid rgba(201,168,76,.22);
          color: #C4B49A; padding: 10px 14px; font-size: 14px;
          font-family: Georgia, serif; outline: none; border-radius: 0;
        }
        .alf-input::placeholder { color: #3D3020; }
        .alf-input:focus { border-color: rgba(201,168,76,.45); }
      `}</style>

      <div style={{
        minHeight: '100vh',
        background: '#070508',
        display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center',
        padding: '2.5rem 1.5rem',
        position: 'relative', overflow: 'hidden',
        fontFamily: 'Georgia, "Times New Roman", serif',
        color: '#D4C8B2',
      }}>

        {/* Glow de fundo */}
        <div style={{
          position: 'absolute', top: '50%', left: '50%',
          transform: 'translate(-50%,-50%)',
          width: '520px', height: '520px', borderRadius: '50%',
          background: `radial-gradient(circle, ${col}0D 0%, transparent 68%)`,
          pointerEvents: 'none', transition: 'background 1.2s ease',
        }}/>

        {/* Título */}
        <p style={{
          fontSize: '11px', letterSpacing: '.55em',
          color: '#C9A84C', opacity: .58,
          textTransform: 'uppercase',
          fontFamily: 'sans-serif',
          marginBottom: '4rem', fontWeight: 400,
        }}>— A L F R E D —</p>

        {/* Orbe */}
        <div style={{ position: 'relative', marginBottom: '2.5rem' }}>
          {phase === 'listening' && (<>
            <div style={{ position:'absolute', inset:'-18px', borderRadius:'50%', border:`1px solid ${col}`, animation:'ring 1.4s ease-out infinite' }}/>
            <div style={{ position:'absolute', inset:'-38px', borderRadius:'50%', border:`1px solid ${col}`, animation:'ring 1.4s ease-out .5s infinite' }}/>
          </>)}

          <div
            onClick={() => phase === 'inactive' ? activate() : phase === 'idle' && startListening()}
            style={{
              width: '130px', height: '130px', borderRadius: '50%',
              border: `1px solid ${col}`,
              background: `radial-gradient(circle at 36% 36%, ${col}1C 0%, transparent 72%)`,
              boxShadow: `0 0 ${glow}px ${col}66, inset 0 0 ${Math.round(glow * .35)}px ${col}22`,
              transform: `scale(${scale})`,
              transition: 'border-color .7s, box-shadow .7s, background .7s',
              cursor: (phase === 'idle' || phase === 'inactive') ? 'pointer' : 'default',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              userSelect: 'none',
            }}
          >
            {phase === 'thinking'
              ? <div style={{
                  width: '26px', height: '26px',
                  border: `1.5px solid ${col}`, borderTopColor: 'transparent',
                  borderRadius: '50%', animation: 'spin .85s linear infinite',
                }}/>
              : <span style={{ color: col, fontSize: '28px', fontStyle: 'italic', fontWeight: 300, opacity: .85 }}>A</span>
            }
          </div>
        </div>

        {/* Status */}
        <p style={{
          fontSize: '11px', letterSpacing: '.24em', textTransform: 'uppercase',
          color: col, opacity: .8, transition: 'color .7s',
          fontFamily: 'sans-serif',
          marginBottom: '2.5rem', textAlign: 'center', minHeight: '1.3em',
        }}>{meta.label}</p>

        {/* Conversa */}
        <div style={{ maxWidth: '430px', width: '100%' }}>
          {transcript && (
            <div style={{ animation:'rise .3s ease', marginBottom:'12px', padding:'13px 16px', background:'rgba(255,255,255,0.024)', borderLeft:'2px solid #3A2E18' }}>
              <span style={{ display:'block', fontSize:'9px', letterSpacing:'.25em', textTransform:'uppercase', color:'#3A2E18', fontFamily:'sans-serif', marginBottom:'6px' }}>Sr. Wayne</span>
              <span style={{ fontSize:'14px', color:'#78695A', lineHeight:1.65 }}>{transcript}</span>
            </div>
          )}
          {reply && (
            <div style={{ animation:'rise .4s ease', padding:'13px 16px', background:'rgba(201,168,76,0.038)', borderLeft:`2px solid ${col}` }}>
              <span style={{ display:'block', fontSize:'9px', letterSpacing:'.25em', textTransform:'uppercase', color:'#C9A84C', fontFamily:'sans-serif', marginBottom:'6px' }}>Alfred</span>
              <span style={{ fontSize:'14px', color:'#C2B29A', lineHeight:1.72 }}>{reply}</span>
            </div>
          )}
        </div>

        {/* Teclado (fallback) */}
        {typeMode && phase !== 'inactive' && (
          <div style={{ display:'flex', gap:'8px', maxWidth:'430px', width:'100%', marginTop:'16px' }}>
            <input
              className="alf-input"
              value={typed}
              onChange={e => setTyped(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && sendTyped()}
              placeholder="O que deseja, Sr. Wayne?"
              autoFocus
            />
            <button
              onClick={sendTyped}
              style={{ background:'transparent', border:'1px solid rgba(201,168,76,.3)', color:'#C9A84C', padding:'0 16px', cursor:'pointer', fontSize:'18px', lineHeight:1 }}
            >↗</button>
          </div>
        )}

        {/* Aviso / erro */}
        {notice && (
          <p style={{ color:'#7A3535', fontSize:'12px', textAlign:'center', marginTop:'14px', maxWidth:'380px', lineHeight:1.65, fontFamily:'sans-serif' }}>
            {notice}
          </p>
        )}

        {/* Controles */}
        {phase !== 'inactive' && (
          <div style={{ display:'flex', gap:'24px', marginTop:'2.5rem', alignItems:'center' }}>
            <button className="alf-ctrl" onClick={() => setShowLog(v => !v)}>
              {showLog ? 'fechar' : 'histórico'}
            </button>
            <button className="alf-ctrl" onClick={() => setTypeMode(v => !v)}>
              {typeMode ? 'voz' : 'teclado'}
            </button>
            {history.length > 0 && (
              <button className="alf-ctrl" onClick={() => {
                setHistory([]); histRef.current = []
                setReply(''); setTx('')
              }}>
                limpar
              </button>
            )}
          </div>
        )}

        {/* Dica */}
        {phase === 'idle' && !showLog && (
          <p style={{ color:'#1A1510', fontSize:'10px', letterSpacing:'.22em', textTransform:'uppercase', marginTop:'2.5rem', textAlign:'center', fontFamily:'sans-serif' }}>
            👏 👏 palmas &nbsp;•&nbsp; espaço &nbsp;•&nbsp; ou clique
          </p>
        )}

        {/* Diagnóstico do microfone ativo */}
        {micLabel && phase !== 'inactive' && (
          <p style={{
            color: /stereo mix|what u hear|mixagem|loopback|cable|voicemeeter/i.test(micLabel) ? '#8A5A3A' : '#241C12',
            fontSize:'10px', marginTop:'10px', textAlign:'center', fontFamily:'sans-serif', maxWidth:'380px', lineHeight:1.6,
          }}>
            🎙 {micLabel}
            {/stereo mix|what u hear|mixagem|loopback|cable|voicemeeter/i.test(micLabel) && (
              <><br/>⚠ isso parece ser um dispositivo de loopback, não seu microfone físico</>
            )}
          </p>
        )}

        {/* Histórico */}
        {showLog && (
          <div style={{ marginTop:'2rem', maxWidth:'430px', width:'100%', maxHeight:'260px', overflowY:'auto', padding:'16px', background:'rgba(0,0,0,.38)', borderTop:'1px solid rgba(255,255,255,.04)' }}>
            {history.length === 0
              ? <p style={{ color:'#2C2018', fontSize:'12px', textAlign:'center', fontFamily:'sans-serif' }}>Sem histórico ainda.</p>
              : history.map((m, i) => (
                <div key={i} style={{ marginBottom:'13px', paddingBottom:'13px', borderBottom: i < history.length - 1 ? '1px solid rgba(255,255,255,.03)' : 'none' }}>
                  <span style={{ display:'block', fontSize:'9px', letterSpacing:'.2em', textTransform:'uppercase', color: m.role === 'user' ? '#3A2E18' : '#8C6820', marginBottom:'5px', fontFamily:'sans-serif' }}>
                    {m.role === 'user' ? 'Sr. Wayne' : 'Alfred'}
                  </span>
                  <span style={{ fontSize:'13px', color: m.role === 'user' ? '#58503E' : '#9A8060', lineHeight:1.65 }}>{m.content}</span>
                </div>
              ))
            }
          </div>
        )}
      </div>
    </>
  )
}
