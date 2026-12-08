import React, { useState, useEffect, useRef } from 'react';
import { Volume2, VolumeX, AlertTriangle, RotateCcw, X } from 'lucide-react';
import { ChatMessage } from '../types';

interface VoiceAssistantViewProps {
  onLeadCaptured: () => void;
  initialProductContext?: string | null;
  onClearProductContext?: () => void;
}

const isUrduOrRomanUrduClient = (text: string): boolean => {
  if (!text) return false;
  if (/[\u0600-\u06FF]/.test(text)) return true;
  return /\b(kya|kia|hy|hai|hain|hun|hoon|kitna|kitnay|kitne|kitni|lagay|lagega|chahiye|chaiye|chahiyay|batao|btayen|bataiye|qeemat|keemat|bijli|ghar|mera|meri|naam|acha|theek|salam|assalam|aoa|bhai|yaar|yr|konsa|konsi|behtar|sahi|nahi|nhi|kuch|yay|mujhe|mujhy|zyada|kharcha|madad|krna|karna|kro|karo)\b/i.test(
    text
  );
};

const buildClientFallbackReply = (userText: string): string => {
  const q = (userText || '').toLowerCase().trim();
  const useRomanUrdu = isUrduOrRomanUrduClient(userText);

  const offTopic =
    /\b(car|cars|gari|gaari|bike|motorcycle|vehicle|food|pizza|burger|weather|movie|hotel|flight|loan|cricket|doctor|coding|politics)\b/i;

  if (offTopic.test(q)) {
    return useRomanUrdu
      ? 'Maazrat, main ek AI Solar Sales Agent hoon aur sirf solar panels, inverters, batteries aur net metering ke baare mein sahi maloomat de sakta hoon. Aap solar systems ke mutalliq kuch bhi pooch sakte hain.'
      : 'To be honest, I am an AI Solar Sales Agent and can only help with solar panels, inverters, batteries, net metering, and electricity cost reduction. Feel free to ask anything related to solar systems!';
  }

  return useRomanUrdu
    ? 'Network issue ki wajah se server se rabta nahi ho saka, lekin mukhtasir maloomat yeh hai ke Pakistan mein Longi/Jinko 585W panels ~PKR 31-33/Watt hain, aur 5kW Hybrid system ~PKR 1.2M se 1.45M aur 10kW ~PKR 2.35M se 2.75M mein lagta hai. Exact rate ke liye baraye meharbani dobara try karein ya apna shehar aur phone number share karein.'
    : 'I could not reach the server right now, so here is a verified summary: in Pakistan, Tier-1 panels (Longi/Jinko 585W) run ~PKR 31-33/Watt, while turnkey 5kW systems cost ~PKR 1.2M-1.45M and 10kW systems cost ~PKR 2.35M-2.75M. Please retry for a custom answer or share your city and phone number.';
};

export const VoiceAssistantView: React.FC<VoiceAssistantViewProps> = ({
  onLeadCaptured,
  initialProductContext,
  onClearProductContext,
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    if (initialProductContext) {
      return [
        {
          id: 'msg-init',
          sender: 'agent',
          text: `Welcome! I can assist you with ${initialProductContext}. Ask me in English or Roman Urdu about pricing, specs, net metering, or an honest quotation.`,
          timestamp: 'Just now',
        },
      ];
    }
    return [
      {
        id: 'msg-1',
        sender: 'agent',
        text: 'Hello! I am your AI Sales Agent. Tap the microphone or type below in English or Roman Urdu — ask about Longi or Jinko solar panels, inverters, net metering, or share your contact details for a site survey.',
        timestamp: 'Just now',
      },
    ];
  });

  const [inputText, setInputText] = useState('');
  const [statusText, setStatusText] = useState<string>('Online');
  const [isListening, setIsListening] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<string | null>(initialProductContext || null);
  const [speechInputLang, setSpeechInputLang] = useState<'en-US' | 'ur-PK'>('en-US');

  // Error & Fallback State
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [lastFailedQuery, setLastFailedQuery] = useState<string | null>(null);

  // Natural Human Male Voice State
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

  const chatWindowRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<any>(null);
  const speakTimeoutRef = useRef<any>(null);
  const speechWatchdogRef = useRef<any>(null);
  const handleSendRef = useRef<(text?: string) => void>(() => {});

  // Scoped container scroll - does NOT jump or yank the outer page/window
  useEffect(() => {
    if (chatWindowRef.current) {
      chatWindowRef.current.scrollTo({
        top: chatWindowRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }
  }, [messages, isProcessing]);

  // Load browser neural / natural voices with active poller for mobile/Chrome
  useEffect(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const updateVoices = () => {
        try {
          const available = window.speechSynthesis.getVoices();
          if (available && available.length > 0) {
            setVoices(available);
          }
        } catch {
          // ignore speech synthesis list read error
        }
      };

      updateVoices();
      window.speechSynthesis.onvoiceschanged = updateVoices;

      const intervalId = setInterval(updateVoices, 200);
      const stopTimer = setTimeout(() => clearInterval(intervalId), 3000);

      return () => {
        clearInterval(intervalId);
        clearTimeout(stopTimer);
      };
    }
  }, []);

  // When initialProductContext changes from outside
  useEffect(() => {
    if (initialProductContext) {
      setSelectedProduct(initialProductContext);
      const contextualMsg: ChatMessage = {
        id: `agent-ctx-${Date.now()}`,
        sender: 'agent',
        text: `I see you are interested in ${initialProductContext}! Ask me in English or Roman Urdu about current rates, warranty, compatibility, or share your contact details for an on-site quotation.`,
        timestamp: 'Just now',
      };
      setMessages((prev) => [...prev, contextualMsg]);
      speakText(contextualMsg.text);
    }
  }, [initialProductContext]);

  // Text formatter for natural male voice pronunciation (English & Roman Urdu)
  const formatTextForSpeech = (text: string): string => {
    let spoken = text;
    spoken = spoken.replace(/[*#_`~]/g, '');
    spoken = spoken.replace(/@+LEAD_JSON@+[\s\S]*?@+END_LEAD_JSON@+/g, '');
    spoken = spoken.replace(/\bPKR\s*([0-9,]+(?:\.[0-9]+)?)\s*M\b/gi, '$1 million rupees');
    spoken = spoken.replace(/\bPKR\s*([0-9,]+(?:\.[0-9]+)?)\s*k\b/gi, '$1 thousand rupees');
    spoken = spoken.replace(/\bPKR\s*([0-9,]+(?:\.[0-9]+)?)/gi, '$1 rupees');
    spoken = spoken.replace(/\b([0-9]+(?:\.[0-9]+)?)\s*kW\b/gi, '$1 kilowatt');
    spoken = spoken.replace(/\b([0-9]+(?:\.[0-9]+)?)\s*kWh\b/gi, '$1 kilowatt hours');
    spoken = spoken.replace(/\b([0-9]+)\s*W\b/g, '$1 watt');
    spoken = spoken.replace(/~/g, 'approximately ');
    spoken = spoken.replace(/\//g, ' per ');
    spoken = spoken.replace(/&/g, ' and ');
    spoken = spoken.replace(/\bBOQ\b/gi, 'quotation');
    spoken = spoken.replace(/\bDISCOs\b/gi, 'power distribution companies');
    spoken = spoken.replace(/\bLESCO\b/gi, 'Lesco');
    spoken = spoken.replace(/\bMEPCO\b/gi, 'Mepco');
    spoken = spoken.replace(/\bIESCO\b/gi, 'Iesco');
    spoken = spoken.replace(/\bFESCO\b/gi, 'Fesco');
    spoken = spoken.replace(/\bK-Electric\b/gi, 'K Electric');
    return spoken.trim();
  };

  // Split into clean sentence chunks to prevent Chrome/Mobile 15s speech cutoff bug
  const splitTextIntoSentences = (text: string): string[] => {
    const rawSentences = text.match(/[^.!?]+[.!?]+(\s+|$)|[^.!?]+$/g) || [text];
    return rawSentences.map((s) => s.trim()).filter((s) => s.length > 0);
  };

  // Select highest-fidelity natural male voice available on the user's device/browser
  const getNaturalMaleVoice = (): SpeechSynthesisVoice | null => {
    if (!voices || voices.length === 0) return null;
    const englishVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('en'));
    const pool = englishVoices.length > 0 ? englishVoices : voices;

    const preferredMale = [
      'Microsoft Guy Online (Natural)',
      'Microsoft Ryan Online (Natural)',
      'Microsoft Andrew Online (Natural)',
      'Microsoft Brian Online (Natural)',
      'Microsoft Christopher Online (Natural)',
      'Microsoft Eric Online (Natural)',
      'Microsoft Steffan Online (Natural)',
      'Google UK English Male',
      'Daniel',
      'Arthur',
      'Oliver',
      'Alex',
      'Aaron',
      'Microsoft George',
      'Microsoft Mark',
      'Microsoft David',
      'Microsoft Ravi',
      'Rishi',
    ];

    for (const name of preferredMale) {
      const found = pool.find((v) => v.name.toLowerCase().includes(name.toLowerCase()));
      if (found) return found;
    }

    const femaleKeywords = [
      'female',
      'woman',
      'jenny',
      'aria',
      'sonia',
      'samantha',
      'victoria',
      'karen',
      'zira',
      'hazel',
      'susan',
      'ava',
      'zoe',
      'moira',
      'heera',
      'natasha',
      'libby',
      'clara',
    ];

    const nonFemaleNatural = pool.find((v) => {
      const lower = v.name.toLowerCase();
      const isNatural =
        lower.includes('natural') ||
        lower.includes('neural') ||
        lower.includes('online') ||
        lower.includes('premium') ||
        lower.includes('male');
      const isFemale = femaleKeywords.some((fk) => lower.includes(fk));
      return isNatural && !isFemale;
    });
    if (nonFemaleNatural) return nonFemaleNatural;

    const anyNonFemale = pool.find((v) => {
      const lower = v.name.toLowerCase();
      return !femaleKeywords.some((fk) => lower.includes(fk));
    });
    if (anyNonFemale) return anyNonFemale;

    return pool.find((v) => v.lang === 'en-US') || pool[0];
  };

  const stopSpeaking = () => {
    if (speakTimeoutRef.current) {
      clearTimeout(speakTimeoutRef.current);
      speakTimeoutRef.current = null;
    }
    if (speechWatchdogRef.current) {
      clearTimeout(speechWatchdogRef.current);
      speechWatchdogRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore cancel error
      }
    }
    setIsSpeaking(false);
  };

  // High-Quality Male Speech Synthesis for agent voice reply
  const speakText = (text: string) => {
    stopSpeaking();
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }

    const clean = formatTextForSpeech(text);
    if (!clean) return;

    speakTimeoutRef.current = setTimeout(() => {
      try {
        if (window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
        }

        const sentences = splitTextIntoSentences(clean);
        if (sentences.length === 0) return;

        const chosenVoice = getNaturalMaleVoice();
        setIsSpeaking(true);

        // Safety watchdog so UI never gets stuck in Speaking state
        const maxDurationMs = Math.max(12000, clean.length * 110);
        speechWatchdogRef.current = setTimeout(() => {
          setIsSpeaking(false);
        }, maxDurationMs);

        sentences.forEach((sentence, index) => {
          const utterance = new SpeechSynthesisUtterance(sentence);
          if (chosenVoice) {
            utterance.voice = chosenVoice;
            utterance.lang = chosenVoice.lang;
          } else {
            utterance.lang = 'en-US';
          }

          // Clear, warm, natural male voice tuning
          utterance.rate = 0.98;
          utterance.pitch = 0.92;
          utterance.volume = 1.0;

          if (index === 0) {
            utterance.onstart = () => setIsSpeaking(true);
          }

          if (index === sentences.length - 1) {
            utterance.onend = () => {
              if (speechWatchdogRef.current) clearTimeout(speechWatchdogRef.current);
              setIsSpeaking(false);
            };
            utterance.onerror = () => {
              if (speechWatchdogRef.current) clearTimeout(speechWatchdogRef.current);
              setIsSpeaking(false);
            };
          }

          window.speechSynthesis.speak(utterance);
        });
      } catch (err) {
        console.warn('Speech synthesis error:', err);
        setIsSpeaking(false);
      }
    }, 45);
  };

  // Initialize Speech Recognition with cross-browser detection and language support
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const SpeechRecognition =
        (window as any).SpeechRecognition ||
        (window as any).webkitSpeechRecognition ||
        (window as any).mozSpeechRecognition ||
        (window as any).msSpeechRecognition;

      if (!SpeechRecognition) {
        return;
      }

      try {
        const recognition = new SpeechRecognition();
        recognition.continuous = false;
        recognition.interimResults = false;
        recognition.lang = speechInputLang;

        recognition.onstart = () => {
          setIsListening(true);
          setStatusText(
            speechInputLang === 'ur-PK' ? 'Listening (Urdu)...' : 'Listening to your voice...'
          );
        };

        recognition.onresult = (event: any) => {
          const transcript = event.results?.[0]?.[0]?.transcript || '';
          setIsListening(false);
          setStatusText('Processing voice...');
          if (transcript.trim()) {
            handleSendRef.current(transcript.trim());
          } else {
            setStatusText('No speech captured. Please try again or type.');
          }
        };

        recognition.onerror = (e: any) => {
          setIsListening(false);
          const errorType = e?.error || 'unknown';
          if (errorType === 'not-allowed' || errorType === 'permission-denied' || errorType === 'service-not-allowed') {
            setStatusText('Microphone permission denied. Please allow mic access or type below.');
            setErrorNotice('Microphone access is blocked by your browser. Please allow permissions or type your question below.');
          } else if (errorType === 'audio-capture') {
            setStatusText('No microphone detected on this device. Please type below.');
            setErrorNotice('No working microphone was detected. You can still type in English or Roman Urdu.');
          } else if (errorType === 'no-speech') {
            setStatusText('No speech detected. Tap microphone again or type below.');
          } else if (errorType === 'network') {
            setStatusText('Voice recognition network error. You can type below.');
            setErrorNotice('Speech recognition encountered a network issue. Please type your question below.');
          } else if (errorType !== 'aborted') {
            setStatusText('Voice recognition unavailable. Please type below.');
          } else {
            setStatusText('Online');
          }
        };

        recognition.onend = () => {
          setIsListening(false);
          setStatusText((prev) =>
            prev.startsWith('Listening') ? 'Online' : prev
          );
        };

        recognitionRef.current = recognition;
      } catch (err) {
        console.warn('SpeechRecognition initialization error:', err);
      }
    }

    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignore cleanup error
        }
      }
    };
  }, [speechInputLang]);

  useEffect(() => {
    return () => {
      stopSpeaking();
    };
  }, []);

  const toggleMic = () => {
    if (isSpeaking) {
      stopSpeaking();
    }

    if (isListening) {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
      }
      setIsListening(false);
      setStatusText('Online');
      return;
    }

    if (recognitionRef.current) {
      setErrorNotice(null);
      try {
        recognitionRef.current.lang = speechInputLang;
        recognitionRef.current.start();
        setIsListening(true);
        setStatusText(
          speechInputLang === 'ur-PK' ? 'Listening (Urdu)...' : 'Listening to your voice...'
        );
      } catch {
        try {
          recognitionRef.current.abort();
          recognitionRef.current.lang = speechInputLang;
          recognitionRef.current.start();
          setIsListening(true);
          setStatusText(
            speechInputLang === 'ur-PK' ? 'Listening (Urdu)...' : 'Listening to your voice...'
          );
        } catch {
          setStatusText('Microphone could not start. Please type your question below.');
          setErrorNotice('Could not activate microphone. Please check browser mic permissions or type below.');
        }
      }
    } else {
      setStatusText('Speech recognition not supported in this browser. Please type below.');
      setErrorNotice('Voice input is not supported in this browser. Please type your question in English or Roman Urdu.');
    }
  };

  const handleSend = async (textToSend?: string) => {
    const text = (textToSend || inputText).trim();
    if (!text || isProcessing) return;

    stopSpeaking();
    setErrorNotice(null);
    setLastFailedQuery(null);

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      sender: 'customer',
      text,
      timestamp: 'Just now',
    };

    const newHistory = [...messages, userMsg];
    setMessages(newHistory);
    setInputText('');
    setIsProcessing(true);
    setStatusText('AI Sales Agent is answering...');

    const controller = new AbortController();
    const requestTimeout = setTimeout(() => controller.abort(), 12000);

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: newHistory,
          productContext: selectedProduct || undefined,
        }),
        signal: controller.signal,
      });

      clearTimeout(requestTimeout);

      let data: any = null;
      try {
        data = await res.json();
      } catch {
        throw new Error('Invalid response received from server.');
      }

      if (!res.ok) {
        throw new Error(data?.error || `Request failed with status ${res.status}.`);
      }

      if (data?.fallbackUsed && data?.fallbackReason) {
        setErrorNotice(data.fallbackReason);
      }

      const reply =
        typeof data?.reply === 'string' && data.reply.trim()
          ? data.reply.trim()
          : buildClientFallbackReply(text);

      const agentMsg: ChatMessage = {
        id: `agent-${Date.now()}`,
        sender: 'agent',
        text: reply,
        timestamp: 'Just now',
      };

      setMessages((prev) => [...prev, agentMsg]);
      setStatusText('Online');

      if (data?.leadCaptured || data?.capturedLead) {
        onLeadCaptured();
        try {
          window.dispatchEvent(new CustomEvent('solar_crm_lead_captured'));
        } catch {
          // ignore dispatch failure
        }
      }

      speakText(reply);
    } catch (err: any) {
      clearTimeout(requestTimeout);
      const isTimeout = err?.name === 'AbortError';
      const readableError = isTimeout
        ? 'The server took too long to respond. Showing an offline solar summary — you can retry below.'
        : err?.message || 'Connection error while contacting AI Sales Agent. Showing offline fallback response.';

      setErrorNotice(readableError);
      setLastFailedQuery(text);

      const fallbackReply = buildClientFallbackReply(text);
      const fallbackMsg: ChatMessage = {
        id: `agent-${Date.now()}`,
        sender: 'agent',
        text: fallbackReply,
        timestamp: 'Just now',
      };
      setMessages((prev) => [...prev, fallbackMsg]);
      setStatusText('Offline fallback active');
      speakText(fallbackReply);
    } finally {
      setIsProcessing(false);
    }
  };

  useEffect(() => {
    handleSendRef.current = handleSend;
  });

  return (
    <main id="main">
      <section className="section-tight">
        <div className="container assistant-shell">
          {/* Left Console: Voice Mic Stage & Quick Prompts */}
          <aside className="voice-console">
            <div className="mic-stage">
              <div>
                <button
                  className={`mic-button ${isListening ? 'listening' : ''}`}
                  type="button"
                  data-mic-button
                  aria-label={isListening ? 'Stop listening' : 'Start microphone voice input'}
                  onClick={toggleMic}
                  style={{
                    position: 'relative',
                    transition: 'all 0.2s ease',
                    marginInline: 'auto',
                  }}
                >
                  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: '28px', height: '28px' }}>
                    <path
                      d="M12 14.5a3.5 3.5 0 0 0 3.5-3.5V6a3.5 3.5 0 1 0-7 0v5a3.5 3.5 0 0 0 3.5 3.5Z"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                    <path
                      d="M19 11a7 7 0 0 1-14 0M12 18v3M8.5 21h7"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>

                <h2 className="console-title" data-console-title style={{ fontSize: '1.25rem', marginTop: '14px' }}>
                  {isListening
                    ? 'Listening...'
                    : isSpeaking
                    ? 'Speaking...'
                    : 'Tap to speak'}
                </h2>

                <p className="console-copy" data-console-copy style={{ fontSize: '0.9rem', color: 'var(--muted)', minHeight: '1.8em' }}>
                  {statusText !== 'Online'
                    ? statusText
                    : 'Ask in English or Roman Urdu about solar prices, packages, or net metering.'}
                </p>

                {/* Speech Recognition Language Selector (English / Urdu) */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    margin: '8px auto 14px',
                    padding: '4px',
                    background: '#f1f5f9',
                    borderRadius: '8px',
                    width: 'fit-content',
                  }}
                >
                  <span style={{ fontSize: '0.74rem', color: 'var(--muted)', padding: '0 6px', fontWeight: 600 }}>
                    Mic Language:
                  </span>
                  <button
                    type="button"
                    onClick={() => setSpeechInputLang('en-US')}
                    style={{
                      border: 'none',
                      padding: '4px 10px',
                      borderRadius: '6px',
                      fontSize: '0.76rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      background: speechInputLang === 'en-US' ? '#0d9488' : 'transparent',
                      color: speechInputLang === 'en-US' ? 'white' : 'var(--text)',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    English
                  </button>
                  <button
                    type="button"
                    onClick={() => setSpeechInputLang('ur-PK')}
                    style={{
                      border: 'none',
                      padding: '4px 10px',
                      borderRadius: '6px',
                      fontSize: '0.76rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      background: speechInputLang === 'ur-PK' ? '#0d9488' : 'transparent',
                      color: speechInputLang === 'ur-PK' ? 'white' : 'var(--text)',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    Urdu
                  </button>
                </div>

                {/* Selected Product Context Banner */}
                {selectedProduct && (
                  <div
                    style={{
                      background: 'var(--primary-50)',
                      border: '1px solid #b2e3e1',
                      borderRadius: '12px',
                      padding: '10px 14px',
                      margin: '12px 0 16px',
                      textAlign: 'left',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--primary-700)', fontWeight: 700 }}>
                        Active Product
                      </div>
                      <div style={{ fontSize: '0.88rem', fontWeight: 650, color: '#134e4a' }}>
                        {selectedProduct}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedProduct(null);
                        if (onClearProductContext) onClearProductContext();
                      }}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: 'var(--muted)',
                        cursor: 'pointer',
                        fontSize: '1.1rem',
                        padding: '4px',
                      }}
                      title="Clear product filter"
                    >
                      ✕
                    </button>
                  </div>
                )}

                {/* Sound Control Indicator */}
                {isSpeaking && (
                  <button
                    type="button"
                    onClick={stopSpeaking}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '6px 14px',
                      borderRadius: '999px',
                      background: '#fee2e2',
                      color: '#b91c1c',
                      border: '1px solid #fca5a5',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      marginBottom: '12px',
                      cursor: 'pointer',
                    }}
                  >
                    <VolumeX size={14} />
                    <span>Stop Audio</span>
                  </button>
                )}

                {/* Simple & Clear Quick Prompts */}
                <div className="quick-prompts" aria-label="Sample questions">
                  <button
                    className="prompt-chip"
                    type="button"
                    onClick={() => handleSend('What is the price of a 5kW solar system?')}
                  >
                    5kW Solar Price
                  </button>
                  <button
                    className="prompt-chip"
                    type="button"
                    onClick={() => handleSend('What are Longi and Jinko panel rates right now?')}
                  >
                    Longi vs Jinko Panels
                  </button>
                  <button
                    className="prompt-chip"
                    type="button"
                    onClick={() => handleSend('5kW solar system Pakistan mein kitnay ka lagay ga?')}
                  >
                    5kW Rate (Roman Urdu)
                  </button>
                  <button
                    className="prompt-chip"
                    type="button"
                    onClick={() => handleSend('What is the cost of Felicity 5.12kWh lithium battery?')}
                  >
                    Lithium Battery Backup
                  </button>
                  <button
                    className="prompt-chip"
                    type="button"
                    onClick={() => handleSend('How does net metering work with LESCO and K-Electric?')}
                  >
                    Net Metering Process
                  </button>
                  <button
                    className="prompt-chip"
                    type="button"
                    onClick={() => handleSend('I want to book a free rooftop solar survey')}
                  >
                    Free Rooftop Survey
                  </button>
                </div>
              </div>
            </div>
          </aside>

          {/* Right Section: Conversation History & Input */}
          <section className="conversation-card card">
            <div className="chat-header">
              <div>
                <h2 style={{ fontSize: '1.25rem', margin: 0 }}>Live Voice & Text Sales Assistant</h2>
                <span style={{ color: 'var(--muted)', fontSize: '0.85rem' }}>
                  AI Sales Agent • English & Roman Urdu Support
                </span>
              </div>
              <span className="status-dot" data-assistant-status>
                {statusText === 'Processing voice...'
                  ? 'Transcribing...'
                  : isListening
                  ? 'Listening...'
                  : isProcessing
                  ? 'Thinking...'
                  : isSpeaking
                  ? 'Speaking...'
                  : 'Online'}
              </span>
            </div>

            {/* Error & Fallback Banner */}
            {errorNotice && (
              <div
                role="alert"
                style={{
                  margin: '10px 16px 0',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  background: '#fffbeb',
                  border: '1px solid #fcd34d',
                  color: '#92400e',
                  fontSize: '0.82rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1 }}>
                  <AlertTriangle size={16} style={{ flexShrink: 0, color: '#d97706' }} />
                  <span>{errorNotice}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                  {lastFailedQuery && !isProcessing && (
                    <button
                      type="button"
                      onClick={() => handleSend(lastFailedQuery)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '4px 10px',
                        borderRadius: '6px',
                        border: '1px solid #d97706',
                        background: '#fef3c7',
                        color: '#92400e',
                        fontSize: '0.76rem',
                        fontWeight: 650,
                        cursor: 'pointer',
                      }}
                    >
                      <RotateCcw size={12} />
                      <span>Retry</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setErrorNotice(null)}
                    aria-label="Dismiss notice"
                    style={{
                      background: 'none',
                      border: 'none',
                      color: '#92400e',
                      cursor: 'pointer',
                      padding: '2px',
                      display: 'flex',
                      alignItems: 'center',
                    }}
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
            )}

            <div
              ref={chatWindowRef}
              className="chat-window"
              data-chat-window
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
                padding: '16px',
                overflowY: 'auto',
                minHeight: '380px',
                maxHeight: '520px',
              }}
            >
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: msg.sender === 'customer' ? 'flex-end' : 'flex-start',
                    maxWidth: '100%',
                  }}
                >
                  <div
                    className={`message ${msg.sender === 'agent' ? 'agent' : 'user'}`}
                    style={{
                      position: 'relative',
                      wordBreak: 'break-word',
                      maxWidth: '92%',
                      lineHeight: 1.5,
                      fontSize: '0.94rem',
                    }}
                  >
                    {msg.text}

                    {/* Re-listen button for Agent replies */}
                    {msg.sender === 'agent' && (
                      <button
                        type="button"
                        onClick={() => speakText(msg.text)}
                        title="Listen to this response"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          marginLeft: '8px',
                          marginTop: '6px',
                          background: 'rgba(0,0,0,0.04)',
                          border: 'none',
                          borderRadius: '6px',
                          padding: '2px 8px',
                          fontSize: '0.74rem',
                          color: 'var(--primary-700)',
                          cursor: 'pointer',
                        }}
                      >
                        <Volume2 size={12} />
                        <span>Listen</span>
                      </button>
                    )}
                  </div>
                  <span
                    style={{
                      fontSize: '0.72rem',
                      color: 'var(--muted)',
                      marginTop: '3px',
                      padding: '0 6px',
                    }}
                  >
                    {msg.sender === 'agent' ? 'AI Sales Agent' : 'You'} • {msg.timestamp}
                  </span>
                </div>
              ))}

              {/* Chatbot Typing Indicator / Loading Animation */}
              {isProcessing && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-start',
                    maxWidth: '100%',
                  }}
                >
                  <div
                    className="message agent"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      padding: '12px 18px',
                      borderRadius: '16px 16px 16px 4px',
                      background: 'white',
                      border: '1px solid #d1fae5',
                      boxShadow: '0 2px 8px rgba(13, 148, 136, 0.08)',
                    }}
                  >
                    <span style={{ fontSize: '0.85rem', color: '#0d9488', fontWeight: 600 }}>
                      AI Sales Agent is preparing answer
                    </span>
                    <div style={{ display: 'flex', gap: '4px', alignItems: 'center', marginTop: '2px' }}>
                      <span className="typing-dot dot-1" />
                      <span className="typing-dot dot-2" />
                      <span className="typing-dot dot-3" />
                    </div>
                  </div>
                  <span
                    style={{
                      fontSize: '0.72rem',
                      color: 'var(--muted)',
                      marginTop: '3px',
                      padding: '0 6px',
                    }}
                  >
                    AI Sales Agent • Processing...
                  </span>
                </div>
              )}
            </div>

            {/* Input Form with Mobile-Optimized Layout */}
            <form
              className="chat-input-row"
              style={{
                display: 'flex',
                gap: '10px',
                padding: '12px 16px',
                borderTop: '1px solid var(--border)',
                background: 'var(--surface)',
                alignItems: 'center',
              }}
              onSubmit={(e) => {
                e.preventDefault();
                handleSend();
              }}
            >
              <input
                className="input"
                type="text"
                placeholder="Ask any question..."
                data-chat-input
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                style={{ flex: 1, padding: '11px 14px', fontSize: '0.92rem' }}
              />

              <button
                type="button"
                className="btn btn-ghost"
                onClick={toggleMic}
                aria-label="Microphone button"
                style={{
                  padding: '10px',
                  borderRadius: '12px',
                  color: isListening ? '#dc2626' : 'var(--text)',
                }}
                title="Use Microphone"
              >
                <svg viewBox="0 0 24 24" fill="none" style={{ width: '20px', height: '20px' }}>
                  <path
                    d="M12 14.5a3.5 3.5 0 0 0 3.5-3.5V6a3.5 3.5 0 1 0-7 0v5a3.5 3.5 0 0 0 3.5 3.5Z"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M19 11a7 7 0 0 1-14 0M12 18v3M8.5 21h7"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>

              <button
                className="btn btn-primary"
                type="submit"
                data-chat-send
                disabled={isProcessing || !inputText.trim()}
                style={{ minWidth: '76px', padding: '11px 18px' }}
              >
                {isProcessing ? '...' : 'Send'}
              </button>
            </form>
          </section>
        </div>
      </section>
    </main>
  );
};
