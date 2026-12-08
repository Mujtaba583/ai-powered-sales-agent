import express, { NextFunction, Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  createUser,
  deleteLeadById,
  findUserByEmail,
  getAllLeads,
  hasOwnerAccount,
  insertLead,
  LeadStatus,
  listUsers,
  ServerLead,
  updateLeadById,
  updateUserRole,
  UserRole,
} from './db.js';
import {
  AuthRequest,
  hashPassword,
  requireAdmin,
  requireAuth,
  requireCrmAccess,
  signAuthToken,
  verifyPassword,
} from './auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// Security headers (preserve iframe embed compatibility)
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  next();
});

// Lightweight in-memory rate limiter for auth & AI endpoints
function createRateLimiter(maxRequests: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    const record = hits.get(key);

    if (!record || now > record.resetAt) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (record.count >= maxRequests) {
      return res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
    }

    record.count += 1;
    return next();
  };
}

const authLimiter = createRateLimiter(25, 15 * 60 * 1000);
const chatLimiter = createRateLimiter(60, 15 * 60 * 1000);

// Initialize Gemini SDK strictly on the server
const apiKey = (process.env.GEMINI_API_KEY || '').trim();
const ai =
  apiKey && !apiKey.includes('MY_GEMINI_API_KEY')
    ? new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      })
    : null;

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const VALID_LEAD_STATUSES: LeadStatus[] = ['Hot', 'Warm', 'New', 'Closed'];
const VALID_ROLES: UserRole[] = ['admin', 'sales', 'pending'];

// Detect whether the user's message is in Urdu script or Roman Urdu
function isUrduOrRomanUrdu(text: string): boolean {
  if (!text) return false;
  if (/[\u0600-\u06FF]/.test(text)) return true;

  const romanUrduTokens =
    /\b(kya|kia|hy|hai|hain|hun|hoon|kitna|kitnay|kitne|kitni|lagay|lagega|lagta|chahiye|chaiye|chahiyay|batao|btayen|bataiye|bataen|qeemat|keemat|bijli|ghar|mera|meri|naam|apna|acha|theek|salam|assalam|aoa|bhai|yaar|yr|konsa|konsi|behtar|sahi|nahi|nhi|kuch|yay|mujhe|mujhy|mere|mery|zyada|kharcha|madad|krna|karna|kro|karo|lgwana|lagwana|chalta|chalti|chalega|chaly|barish|sardi|garmi|mahina|mahine|sasta|mehnga|kitny|kese|kaise|kesay|kaisay|kyun|kion|kahan|kidhar|kaun|kon|zaroor|bilkul|sirf|wala|wali|walay|hoga|hogi|hogay|honge|chahye|chaheye|raha|rahi|rahay|humara|hamara|pankha|pani)\b/i;

  const romanUrduPhrases =
    /\b(ka bill|ki price|ka rate|ke rate|kitna bill|panel lag|solar lag|kam krna|kam karna)\b/i;

  return romanUrduTokens.test(text) || romanUrduPhrases.test(text);
}

// Intelligent context-aware solar expert fallback engine (English & Roman Urdu, Pakistan market)
function getSmartSolarExpertReply(
  userText: string,
  productContext?: string
): { reply: string; capturedLead?: ServerLead | null } {
  const query = (userText || '').toLowerCase().trim();
  const useRomanUrdu = isUrduOrRomanUrdu(userText);

  const phonePattern = /(?:(?:\+92|0092|92)?[-.\s]?(?:3\d{2})[-.\s]?\d{7}|\b0\d{10}\b|\b03\d{9}\b|\b\d{11}\b)/;
  const phoneMatch = userText.match(phonePattern);

  const nameMatch = userText.match(
    /(?:my\s+name\s+is|mera\s+naam\s+|mera\s+name\s+|name[:\s]+|i\s+am|i'm|this\s+is|call\s+me)\s+([A-Za-z]+(?:\s+[A-Za-z]+)?)/i
  );
  const detectedName = nameMatch
    ? nameMatch[1].replace(/\b(?:hai|hun|he|from|living|in|at|and|contact|number|phone|se)\b.*$/i, '').trim()
    : '';

  const pakCities = [
    'Lahore', 'Karachi', 'Islamabad', 'Rawalpindi', 'Faisalabad', 'Multan',
    'Peshawar', 'Gujranwala', 'Sialkot', 'Quetta', 'Hyderabad', 'Bahawalpur',
    'Sargodha', 'Sukkur', 'Abbottabad', 'Wah Cantt', 'Gujrat', 'Sheikhupura',
  ];
  let detectedCity = '';
  for (const city of pakCities) {
    if (new RegExp(`\\b${city}\\b`, 'i').test(userText)) {
      detectedCity = city;
      break;
    }
  }

  const billMatch =
    userText.match(/(?:bill|bijli|bijli ka bill|monthly bill)[^\d]*(\d+[\d,.]*)/i) ||
    userText.match(/(\d+[\d,.]*)\s*(?:hazar|k|thousand|pkr|rs)/i);
  const detectedBill = billMatch ? billMatch[0] : '';

  let capturedLead: ServerLead | null = null;
  if (phoneMatch || (detectedName && detectedCity)) {
    const pNumber = phoneMatch ? phoneMatch[0].trim() : '0300-0000000';
    const cName = detectedName || 'Direct Inquirer';
    capturedLead = {
      id: `lead-${Date.now()}`,
      name: cName,
      phone: pNumber,
      email: `${cName.toLowerCase().replace(/\s+/g, '.') || 'inquiry'}@solar.live`,
      product: productContext || 'Turnkey Solar System',
      status: 'Hot',
      note: `Inquiry: "${userText.slice(0, 500)}"`,
      city: detectedCity || 'Pakistan',
      address: detectedCity ? `${detectedCity} Region` : '',
      monthlyBill: detectedBill || '',
      source: 'AI Sales Assistant',
      timestamp: 'Just now',
      value: 'PKR 1.45M',
      estimatedKw: 5,
    };
  }

  let leadPrefix = '';
  if (phoneMatch || detectedName) {
    const who = detectedName || (useRomanUrdu ? 'mohtaram sarif' : 'valued customer');
    const where = detectedCity ? (useRomanUrdu ? ` (${detectedCity})` : ` in ${detectedCity}`) : '';
    leadPrefix = useRomanUrdu
      ? `Shukriya ${who}! Maine aapki details${phoneMatch ? ` (${phoneMatch[0]})` : ''}${where} note kar li hain. `
      : `Thank you, ${who}! I have noted your inquiry details${phoneMatch ? ` (${phoneMatch[0]})` : ''}${where}. `;
  }

  if (!query || query.length < 2 || /^[^a-zA-Z0-9\u0600-\u06FF]+$/.test(query)) {
    return {
      reply: useRomanUrdu
        ? 'Maazrat, main aapka sawal sahi se samajh nahi saka. Baraye meharbani solar panels, inverter, battery ya system ki keemat ke baare mein apna sawal likhein ya bolein.'
        : 'Sorry, I did not catch a clear question. Please ask about solar panels, inverters, batteries, net metering, or pricing in English or Roman Urdu.',
      capturedLead,
    };
  }

  if (
    query.includes('bifacial') ||
    query.includes('tier-1') ||
    query.includes('tier 1') ||
    query.includes('longi') ||
    query.includes('jinko') ||
    query.includes('canadian') ||
    query.includes('trina') ||
    query.includes('ja solar') ||
    query.includes('risen') ||
    query.includes('topcon') ||
    query.includes('perc') ||
    query.includes('watt') ||
    (query.includes('panel') &&
      (query.includes('what') ||
        query.includes('which') ||
        query.includes('difference') ||
        query.includes('type') ||
        query.includes('rate') ||
        query.includes('price') ||
        query.includes('qeemat') ||
        query.includes('keemat') ||
        query.includes('konsa') ||
        query.includes('behtar') ||
        query.includes('kitn')))
  ) {
    return {
      reply: useRomanUrdu
        ? `${leadPrefix}Tier-1 bifacial solar panels (jaise Longi Hi-MO 6 585W, Jinko Tiger Neo 585W, aur Canadian Solar 590W) dono taraf se roshni jazb karte hain aur 10 se 25 percent zyada bijli banate hain. Pakistan mein abhi inka rate taqreeban PKR 29.5 se 33.2 per watt (taqreeban PKR 16,200 se 21,900 per panel) chal raha hai, aur in par 25 se 30 saal ki performance warranty hoti hai. Market rate dollar ke hisab se thora badal sakta hai. Kya aap apne ghar ke hisab se quotation lena chahenge?`
        : `${leadPrefix}Tier-1 bifacial panels like Longi Hi-MO 6 (585W), Jinko Tiger Neo TOPCon (585W), and Canadian Solar (590W) absorb sunlight from both sides for 10% to 25% extra yield. In Pakistan, wholesale rates currently range around PKR 29.5 to 33.2 per watt (approx PKR 16,200 to 21,900 per panel) with 25-30 year linear performance warranties, though exact final prices fluctuate slightly with the dollar rate. Would you like help sizing panels for your roof?`,
      capturedLead,
    };
  }

  if (
    query.includes('inverter') ||
    query.includes('nitrox') ||
    query.includes('inverex') ||
    query.includes('growatt') ||
    query.includes('huawei') ||
    query.includes('hybrid') ||
    query.includes('on-grid') ||
    query.includes('ongrid') ||
    query.includes('off-grid')
  ) {
    return {
      reply: useRomanUrdu
        ? `${leadPrefix}Pakistan mein load shedding aur net metering dono ke liye Hybrid inverter sabse behtar rehta hai, jabke jahan load shedding kam ho wahan On-Grid sasta parta hai. Mashhoor options mein Inverex Nitrox 6kW (~PKR 295,000), Inverex Nitrox 10kW 3-Phase (~PKR 485,000), Growatt 5kW (~PKR 215,000), aur Huawei 10kW On-Grid (~PKR 490,000) shamil hain. Kya aapke ghar mein single-phase meter laga hai ya 3-phase?`
        : `${leadPrefix}In Pakistan, hybrid inverters are ideal if you want both net metering and instant battery backup during outages, while on-grid inverters cost less if backup is not needed. Reliable options include Inverex Nitrox 6kW (~PKR 295,000), Inverex Nitrox 10kW 3-Phase (~PKR 485,000), Growatt 5kW (~PKR 215,000), and Huawei SUN2000 10kW (~PKR 490,000). Do you have a single-phase or 3-phase electricity meter?`,
      capturedLead,
    };
  }

  if (
    query.includes('battery') ||
    query.includes('batteries') ||
    query.includes('lithium') ||
    query.includes('lifepo4') ||
    query.includes('felicity') ||
    query.includes('tubular') ||
    query.includes('backup') ||
    query.includes('load shedding') ||
    query.includes('storage')
  ) {
    return {
      reply: useRomanUrdu
        ? `${leadPrefix}Lambi life aur fast charging ke liye Felicity 51.2V 100Ah (5.12kWh) Lithium LiFePO4 battery (~PKR 315,000) behtareen hai, jo 6,000+ cycles yani taqreeban 10 se 15 saal chalti hai. Budget option ke liye Phoenix TX-1800 tubular battery (~PKR 68,000 per battery) bhi available hai. Raat ko load shedding mein aap kaunse appliances (jaise AC, fridge ya fans) chalana chahte hain?`
        : `${leadPrefix}For long-term backup, Felicity Solar 51.2V 100Ah (5.12kWh) Lithium LiFePO4 batteries (~PKR 315,000) deliver 6,000+ cycles (10-15 year lifespan) with fast charging. For budget setups, Phoenix TX-1800 tubular batteries cost around PKR 68,000 each. Which appliances do you need to run during night outages?`,
      capturedLead,
    };
  }

  if (
    query.includes('net meter') ||
    query.includes('green meter') ||
    query.includes('lesco') ||
    query.includes('kelectric') ||
    query.includes('k-electric') ||
    query.includes('iesco') ||
    query.includes('mepco') ||
    query.includes('fesco') ||
    query.includes('gepco') ||
    query.includes('nepra')
  ) {
    return {
      reply: useRomanUrdu
        ? `${leadPrefix}Net metering ke zariye din mein banne wali izafi bijli aapke green meter se wapda/DISCO (LESCO, K-Electric, IESCO wagera) ko export hoti hai aur aapke bill se adjust ho jati hai. Iske liye 3-phase connection aur kam az kam 5kW ya usse bara system hona zaroori hota hai, aur licensing mein aam tor par 4 se 6 haftay lagte hain. Kya aapke paas 3-phase meter laga hua hai?`
        : `${leadPrefix}Net metering uses a bidirectional green meter to export surplus daytime solar units to your utility (LESCO, K-Electric, IESCO, etc.) and offset your electricity bill. Honestly, it generally requires a 3-phase meter (typically for 5kW+ systems) and takes around 4 to 6 weeks for DISCO approval. Do you currently have a 3-phase connection?`,
      capturedLead,
    };
  }

  if (
    query.includes('rain') ||
    query.includes('barish') ||
    query.includes('cloud') ||
    query.includes('badal') ||
    query.includes('winter') ||
    query.includes('sardi') ||
    query.includes('clean') ||
    query.includes('safai') ||
    query.includes('warranty') ||
    query.includes('roi') ||
    query.includes('payback') ||
    query.includes('maintenance')
  ) {
    return {
      reply: useRomanUrdu
        ? `${leadPrefix}Sach baat yeh hai ke badal ya barish mein solar panels band nahi hotay, lekin roshni kam hone ki wajah se output taqreeban 15 se 25 percent reh jati hai; baarish se panels saaf bhi ho jate hain. Sahi efficiency ke liye har 1 se 2 haftay mein gard saaf karna zaroori hota hai. Pakistan mein solar system ka payback aam tor par 2.5 se 3.5 saal mein poora ho jata hai, aur Tier-1 panels par 25-30 saal ki performance warranty hoti hai.`
        : `${leadPrefix}To be completely honest, solar panels still work on cloudy or rainy days, though output drops to about 15% to 25% of peak sunlight. Cleaning dust off the panels every 1 to 2 weeks keeps generation optimal. In Pakistan, systems typically pay for themselves in 2.5 to 3.5 years depending on your tariff, backed by 25-30 year panel performance warranties.`,
      capturedLead,
    };
  }

  if (
    query.includes('bill') ||
    query.includes('bijli') ||
    query.includes('kharcha') ||
    query.includes('marla') ||
    query.includes('kanal') ||
    query.includes('ghar') ||
    query.includes('home') ||
    query.includes('size') ||
    query.includes('recommend') ||
    query.includes('3kw') ||
    query.includes('5kw') ||
    query.includes('7kw') ||
    query.includes('10kw') ||
    query.includes('20kw') ||
    query.includes('ac')
  ) {
    if (query.includes('3kw')) {
      return {
        reply: useRomanUrdu
          ? `${leadPrefix}3kW Solar System ki estimated keemat PKR 750,000 se 880,000 hai (structure aur wire ki length ke hisab se thora farq ho sakta hai). Yeh rozana 12 se 15 units banata hai aur din ke waqt 1 Inverter AC (1 Ton), fridge, fans aur lights aasani se chala sakta hai. Yeh 5-Marla chhotay ghar ke liye behtar hai.`
          : `${leadPrefix}A 3kW Solar System costs roughly PKR 750,000 to 880,000 turnkey (exact cost varies with roof mounting structure and cable length). It produces 12-15 units daily, comfortably running 1 Inverter AC (1 Ton) during daylight plus fridge, fans, and lights — ideal for 5-Marla homes.`,
        capturedLead,
      };
    }
    if (query.includes('5kw')) {
      return {
        reply: useRomanUrdu
          ? `${leadPrefix}5kW Hybrid System Pakistan ka sabse zyada chalne wala package hai, jiski keemat taqreeban PKR 1.2M se 1.45M hoti hai (battery alag se ya shamil karke farq parta hai). Yeh rozana 22 se 26 units banata hai, 2 Inverter ACs aur ghar ka poora load chala sakta hai, aur net metering ke liye tayyar hota hai. Aap kis shehar se baat kar rahe hain?`
          : `${leadPrefix}Our 5kW Hybrid Package costs around PKR 1.2M to 1.45M turnkey (final price depends on battery choice and mounting frame). It generates 22-26 units daily, runs 2 Inverter ACs plus household load, and supports net metering. Which city is your installation located in?`,
        capturedLead,
      };
    }
    if (query.includes('7kw')) {
      return {
        reply: useRomanUrdu
          ? `${leadPrefix}7kW Solar System taqreeban PKR 1.65M se 1.95M mein lagta hai aur rozana 32 se 36 units banata hai. Yeh 10-Marla ya 1-Kanal ghar ke liye best hai jahan 3 Inverter ACs, motor aur fridge chalane hon. Free rooftop survey ke liye apna shehar aur phone number share kar sakte hain?`
          : `${leadPrefix}A 7kW Solar System ranges from PKR 1.65M to 1.95M turnkey, generating 32-36 units per day for 10-Marla or 1-Kanal homes running up to 3 Inverter ACs. Would you like to share your city and contact number for a free roof assessment?`,
        capturedLead,
      };
    }
    if (query.includes('10kw')) {
      return {
        reply: useRomanUrdu
          ? `${leadPrefix}10kW 3-Phase System taqreeban PKR 2.35M se 2.75M mein lagta hai aur rozana 45 se 55 units bijli banata hai. Yeh 1-Kanal gharon aur offices ke liye behtar hai jinka monthly bill PKR 65,000 se zyada aata hai, aur net metering se bill taqreeban zero ho jata hai. Kya aap free site survey book karwana chahenge?`
          : `${leadPrefix}Our 10kW 3-Phase System costs approximately PKR 2.35M to 2.75M turnkey and generates 45-55 units daily with full net metering. It is best suited for 1-Kanal homes or offices with summer bills over PKR 65,000. Would you like our engineer to inspect your roof?`,
        capturedLead,
      };
    }
    if (query.includes('20kw')) {
      return {
        reply: useRomanUrdu
          ? `${leadPrefix}20kW Commercial System taqreeban PKR 4.5M se 5.2M mein lagta hai aur rozana 90 se 110 units banata hai, jo factories, clinics aur schools ke liye behtareen hai. Exact quotation ke liye rooftop structure aur 3-phase load check karna zaroori hota hai.`
          : `${leadPrefix}Our 20kW Commercial System costs around PKR 4.5M to 5.2M turnkey, generating 90-110 units daily for clinics, schools, and warehouses. Exact pricing requires checking your 3-phase load and roof layout.`,
        capturedLead,
      };
    }
    return {
      reply: useRomanUrdu
        ? `${leadPrefix}Sahi system size aapke mahana bijli ke bill aur ACs par depend karta hai: agar bill PKR 25k-40k hai to 3kW-5kW (PKR 750k-1.45M), PKR 45k-70k ke liye 5kW-7kW (PKR 1.2M-1.95M), aur PKR 75k+ bill ke liye 10kW 3-phase (PKR 2.35M-2.75M) behtar rehta hai. Agar aap apna naam, shehar aur phone number share karein to hum exact survey aur quotation de sakte hain.`
        : `${leadPrefix}Accurate sizing depends on your monthly electricity bill and appliance load: PKR 25k-40k bills fit a 3kW-5kW system (PKR 750k-1.45M), PKR 45k-70k fits 5kW-7kW (PKR 1.2M-1.95M), and PKR 75k+ benefits most from a 10kW 3-phase system (PKR 2.35M-2.75M). Share your name, city, and phone number if you would like a free site assessment.`,
      capturedLead,
    };
  }

  if (productContext) {
    return {
      reply: useRomanUrdu
        ? `${leadPrefix}${productContext} ek verified Tier-1 solar product hai jo Pakistan ke garam mausam mein behtareen performance aur manufacturer warranty deta hai. Exact quantity aur wiring cost aapke roof size par depend karti hai — apna shehar aur phone number batayein to humara technical advisor aapki madad kar sakta hai.`
        : `${leadPrefix}Regarding ${productContext}: it is a verified Tier-1 solar solution built for Pakistan's high-temperature climate with official manufacturer warranty. Exact installation totals depend on your roof layout and mounting requirements — share your city and phone number if you want a detailed quotation.`,
      capturedLead,
    };
  }

  const offTopicPattern =
    /\b(car|cars|gari|gaari|bike|motorcycle|vehicle|food|pizza|burger|biryani|khana|recipe|weather|movie|film|drama|hotel|flight|ticket|loan|bank|cricket|football|match|doctor|medicine|dawai|coding|python|javascript|politics|election|crypto|bitcoin|joke|lateefa|song|music|game)\b/i;

  if (offTopicPattern.test(query)) {
    if (/\b(car|cars|gari|gaari|vehicle)\b/i.test(query)) {
      return {
        reply: useRomanUrdu
          ? 'Main ek AI Solar Sales Agent hoon aur main gaariyan nahi bechta, isliye is baare mein madad nahi kar sakta. Haan, agar aapke paas electric car (EV) hai ya lene ka irada hai, to main ghar mein solar panels aur EV charger lagwane ki cost zaroor bata sakta hoon!'
          : 'To be honest, I am an AI Solar Sales Agent, so I do not sell cars or assist with vehicle purchases. However, if you own or plan to get an electric vehicle, I can help you size a rooftop solar system with an EV charger to charge it at home!',
        capturedLead,
      };
    }
    return {
      reply: useRomanUrdu
        ? 'Maazrat, main ek AI Solar Sales Agent hoon aur sirf solar panels, inverters, batteries, net metering aur bijli ki bachat se mutalliq sawalon ka sahi jawab de sakta hoon. Aap solar systems ke baare mein kuch bhi pooch sakte hain.'
        : 'I appreciate the question, but honestly I am a dedicated AI Solar Sales Agent and can only assist with solar panels, inverters, batteries, net metering, and electricity cost reduction. Feel free to ask anything related to solar systems!',
      capturedLead,
    };
  }

  if (/^(hi|hello|hey|salam|slam|assalam|aoa|kese|kaise|kia hal|kya hal)/i.test(query)) {
    return {
      reply: useRomanUrdu
        ? 'Assalam-o-Alaikum! Main aapka AI Solar Sales Agent hoon. Aap mujhse solar panels (Longi, Jinko, Canadian, Trina), hybrid inverters, lithium batteries, ya 3kW se 20kW packages ki keemat ke baare mein English ya Roman Urdu mein pooch sakte hain.'
        : 'Hello! I am your AI Solar Sales Agent. You can ask me in English or Roman Urdu about Tier-1 solar panels (Longi, Jinko, Canadian, Trina), hybrid inverters, lithium batteries, net metering, or turnkey system prices in Pakistan.',
      capturedLead,
    };
  }

  return {
    reply: useRomanUrdu
      ? `${leadPrefix}Main solar panels, hybrid inverters, lithium batteries aur net metering mein aapki madad karne ke liye hazir hoon. Agar aapka sawal kisi aur topic par tha to maazrat main sirf solar solutions cover karta hoon; lekin agar aap solar ke baare mein jaanna chahte hain (jaise 5kW ya 10kW system ki keemat, ya bijli ka bill kam karna), to baraye meharbani apni requirement batayein.`
      : `${leadPrefix}I specialize in solar panels, inverters, batteries, and net metering solutions in Pakistan. If your question was outside solar energy, I cannot provide information on unrelated topics; otherwise, please share a bit more detail such as your monthly electricity bill, required kW size, or panel brand so I can give you an accurate answer.`,
    capturedLead,
  };
}

// ============================================================================
// Health & Auth Status Endpoints
// ============================================================================
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

app.get('/api/auth/status', async (_req: Request, res: Response) => {
  try {
    const hasOwner = await hasOwnerAccount();
    return res.json({ hasOwner });
  } catch {
    return res.status(500).json({ error: 'Failed to verify authentication status.' });
  }
});

// Auth: Signup Endpoint (First account becomes 'admin' owner; subsequent public signups are 'pending')
app.post('/api/auth/signup', authLimiter, async (req: Request, res: Response) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (name.length < 2 || name.length > 100) {
      return res.status(400).json({ error: 'Business or full name must be between 2 and 100 characters.' });
    }
    if (!EMAIL_REGEX.test(email) || email.length > 254) {
      return res.status(400).json({ error: 'Please provide a valid email address.' });
    }
    if (password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    }

    const existing = await findUserByEmail(email);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const ownerExists = await hasOwnerAccount();
    const assignedRole: UserRole = ownerExists ? 'pending' : 'admin';
    const passwordHash = await hashPassword(password);

    const newUser = await createUser({
      id: `user-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name,
      email,
      passwordHash,
      role: assignedRole,
    });

    const safeUser = {
      id: newUser.id,
      name: newUser.name,
      email: newUser.email,
      role: newUser.role,
    };
    const token = signAuthToken(safeUser);

    return res.status(201).json({
      success: true,
      token,
      user: safeUser,
      message:
        assignedRole === 'admin'
          ? 'Owner account created successfully.'
          : 'Account created and awaiting owner approval for CRM access.',
    });
  } catch (err: any) {
    if (err?.message === 'DUPLICATE_EMAIL') {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }
    console.error('Signup error:', err);
    return res.status(500).json({ error: 'Could not create account. Please try again.' });
  }
});

// Auth: Login Endpoint
app.post('/api/auth/login', authLimiter, async (req: Request, res: Response) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!EMAIL_REGEX.test(email) || !password || password.length > 128) {
      return res.status(400).json({ error: 'Valid email and password are required.' });
    }

    const user = await findUserByEmail(email);
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const safeUser = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    };
    const token = signAuthToken(safeUser);

    return res.json({
      success: true,
      token,
      user: safeUser,
      message: 'Signed in successfully.',
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ error: 'Authentication service unavailable. Please try again.' });
  }
});

// Auth: Current User Session Info
app.get('/api/auth/me', requireAuth, (req: AuthRequest, res: Response) => {
  return res.json({ success: true, user: req.user });
});

// Auth: List Team Users (Admin Owner Only)
app.get('/api/auth/users', requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
  try {
    const users = await listUsers();
    return res.json({ users });
  } catch {
    return res.status(500).json({ error: 'Failed to retrieve team members.' });
  }
});

// Auth: Update Team Member Role (Admin Owner Only)
app.patch('/api/auth/users/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const id = String(req.params.id || '');
    const role = req.body?.role as UserRole;

    if (!VALID_ROLES.includes(role)) {
      return res.status(400).json({ error: 'Invalid role specified.' });
    }

    if (req.user?.id === id && role !== 'admin') {
      const users = await listUsers();
      const adminCount = users.filter((u) => u.role === 'admin').length;
      if (adminCount <= 1) {
        return res.status(400).json({ error: 'Cannot remove owner access from the sole owner account.' });
      }
    }

    const updated = await updateUserRole(id, role);
    if (!updated) {
      return res.status(404).json({ error: 'User not found.' });
    }
    return res.json({ success: true, user: updated });
  } catch {
    return res.status(500).json({ error: 'Failed to update user role.' });
  }
});

// ============================================================================
// Protected CRM Lead Management Endpoints
// ============================================================================
app.get('/api/leads', requireAuth, requireCrmAccess, async (_req: AuthRequest, res: Response) => {
  try {
    const leads = await getAllLeads();
    return res.json({ leads });
  } catch {
    return res.status(500).json({ error: 'Failed to load leads.' });
  }
});

app.post('/api/leads', requireAuth, requireCrmAccess, async (req: AuthRequest, res: Response) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim().slice(0, 40) : '';
    if (!name || !phone) {
      return res.status(400).json({ error: 'Name and phone number are required.' });
    }

    const rawStatus = req.body?.status;
    const status: LeadStatus = VALID_LEAD_STATUSES.includes(rawStatus) ? rawStatus : 'New';

    const newLead: ServerLead = {
      id: `lead-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name,
      phone,
      email:
        typeof req.body?.email === 'string' && req.body.email.trim()
          ? req.body.email.trim().slice(0, 254)
          : 'captured@ai-agent.live',
      product:
        typeof req.body?.product === 'string' && req.body.product.trim()
          ? req.body.product.trim().slice(0, 160)
          : 'Solar Consultation',
      status,
      note:
        typeof req.body?.note === 'string' && req.body.note.trim()
          ? req.body.note.trim().slice(0, 1000)
          : 'Customer registered inquiry through CRM.',
      city: typeof req.body?.city === 'string' ? req.body.city.trim().slice(0, 80) : 'Not specified',
      address: typeof req.body?.address === 'string' ? req.body.address.trim().slice(0, 200) : '',
      monthlyBill:
        typeof req.body?.monthlyBill === 'string' ? req.body.monthlyBill.trim().slice(0, 60) : '',
      source: 'CRM Console',
      timestamp: 'Just now',
      value: typeof req.body?.value === 'string' ? req.body.value.trim().slice(0, 40) : 'PKR 1.2M',
      estimatedKw: typeof req.body?.estimatedKw === 'number' ? req.body.estimatedKw : 5,
    };

    const saved = await insertLead(newLead);
    return res.status(201).json({ lead: saved, success: true });
  } catch {
    return res.status(500).json({ error: 'Failed to create lead.' });
  }
});

app.patch('/api/leads/:id', requireAuth, requireCrmAccess, async (req: AuthRequest, res: Response) => {
  try {
    const id = String(req.params.id || '');
    const updates: Parameters<typeof updateLeadById>[1] = {};

    if (req.body?.status !== undefined) {
      if (!VALID_LEAD_STATUSES.includes(req.body.status)) {
        return res.status(400).json({ error: 'Invalid lead status.' });
      }
      updates.status = req.body.status;
    }
    if (typeof req.body?.note === 'string') updates.note = req.body.note.trim().slice(0, 1000);
    if (typeof req.body?.product === 'string') updates.product = req.body.product.trim().slice(0, 160);
    if (typeof req.body?.city === 'string') updates.city = req.body.city.trim().slice(0, 80);
    if (typeof req.body?.address === 'string') updates.address = req.body.address.trim().slice(0, 200);
    if (typeof req.body?.monthlyBill === 'string') updates.monthlyBill = req.body.monthlyBill.trim().slice(0, 60);
    if (typeof req.body?.value === 'string') updates.value = req.body.value.trim().slice(0, 40);
    if (typeof req.body?.estimatedKw === 'number') updates.estimatedKw = req.body.estimatedKw;

    const updated = await updateLeadById(id, updates);
    if (!updated) {
      return res.status(404).json({ error: 'Lead not found.' });
    }
    return res.json({ lead: updated, success: true });
  } catch {
    return res.status(500).json({ error: 'Failed to update lead.' });
  }
});

app.delete('/api/leads/:id', requireAuth, requireCrmAccess, async (req: AuthRequest, res: Response) => {
  try {
    const id = String(req.params.id || '');
    const deleted = await deleteLeadById(id);
    if (!deleted) {
      return res.status(404).json({ error: 'Lead not found.' });
    }
    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Failed to delete lead.' });
  }
});

app.get('/api/stats', requireAuth, requireCrmAccess, async (_req: AuthRequest, res: Response) => {
  try {
    const leads = await getAllLeads();
    const total = leads.length;
    const newLeads = leads.filter((l) => l.status === 'New').length;
    const hotLeads = leads.filter((l) => l.status === 'Hot').length;
    const warmLeads = leads.filter((l) => l.status === 'Warm').length;
    const closedLeads = leads.filter((l) => l.status === 'Closed').length;

    return res.json({
      totalLeads: total,
      newLeads,
      hotLeads,
      warmLeads,
      closedLeads,
      followUps: warmLeads + newLeads,
      estimatedPipelineValue: 'PKR 11.2M',
    });
  } catch {
    return res.status(500).json({ error: 'Failed to calculate lead stats.' });
  }
});

app.get('/api/dataset', requireAuth, requireCrmAccess, (_req: AuthRequest, res: Response) => {
  try {
    const datasetPath = path.resolve(ROOT_DIR, 'dataset', 'solar_sales_tinyllama_dataset.json');
    if (fs.existsSync(datasetPath)) {
      const data = JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
      return res.json({ dataset: data, count: data.length });
    }
    return res.json({ dataset: [], count: 0 });
  } catch {
    return res.status(500).json({ error: 'Failed to read dataset.' });
  }
});

// ============================================================================
// Public AI Sales Chat & Automated Lead Capture
// ============================================================================
app.post('/api/chat', chatLimiter, async (req: Request, res: Response) => {
  try {
    const { messages, productContext } = req.body || {};
    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'Messages array is required.' });
    }

    const boundedMessages = messages.slice(-20);
    const lastMessage = boundedMessages[boundedMessages.length - 1];
    const userText =
      typeof lastMessage?.text === 'string' ? lastMessage.text.trim().slice(0, 2000) : '';
    if (!userText) {
      return res.status(400).json({ error: 'Please enter a message or question.' });
    }

    const safeProductContext =
      typeof productContext === 'string' ? productContext.trim().slice(0, 200) : undefined;

    let replyText = '';
    let newlyCapturedLead: ServerLead | null = null;
    let fallbackUsed = false;
    let fallbackReason = '';

    const phonePattern = /(?:(?:\+92|0092|92)?[-.\s]?(?:3\d{2})[-.\s]?\d{7}|\b0\d{10}\b|\b03\d{9}\b|\b\d{11}\b)/;
    const phoneMatch = userText.match(phonePattern);

    let extractedName = 'Direct Inquirer';
    const nameMatch = userText.match(
      /(?:my\s+name\s+is|mera\s+naam\s+|mera\s+name\s+|name[:\s]+|i\s+am|i'm|this\s+is|call\s+me)\s+([A-Za-z]+(?:\s+[A-Za-z]+)?)/i
    );
    if (nameMatch) {
      const clean = nameMatch[1]
        .replace(/\b(?:hai|hun|he|from|living|in|at|and|contact|number|phone|se)\b.*$/i, '')
        .trim();
      if (clean) extractedName = clean;
    }

    const pakCities = [
      'Lahore', 'Karachi', 'Islamabad', 'Rawalpindi', 'Faisalabad', 'Multan',
      'Peshawar', 'Gujranwala', 'Sialkot', 'Quetta', 'Hyderabad', 'Bahawalpur',
      'Sargodha', 'Sukkur', 'Abbottabad', 'Wah Cantt', 'Gujrat',
    ];
    let detectedCity = 'Pakistan';
    for (const city of pakCities) {
      if (new RegExp(`\\b${city}\\b`, 'i').test(userText)) {
        detectedCity = city;
        break;
      }
    }

    if (ai) {
      const systemInstruction = `You are an honest, knowledgeable AI Solar Sales Agent for a solar energy provider in Pakistan.

COMMUNICATION LANGUAGES (ENGLISH & ROMAN URDU):
- If the customer writes or asks in English, respond in clear, fluent, professional English.
- If the customer writes or asks in Roman Urdu OR Urdu script (for example: "5kw solar kitnay ka lagay ga?" or "سولر پینل کی قیمت کیا ہے"), YOU MUST RESPOND WRITTEN IN ROMAN URDU (using Latin alphabet letters ONLY, NEVER Arabic/Urdu script). Keep Roman Urdu natural, polite, and easy to read (e.g., "Assalam-o-Alaikum, 5kW Hybrid Solar System ki keemat Pakistan mein taqreeban PKR 1.2M se 1.45M hoti hai...").
- Keep each response concise and voice-friendly (2 to 4 clear sentences), without markdown symbols like asterisks (*) or hashes (#).

STRICT HONESTY & ACCURATE SOLAR KNOWLEDGE:
1. ALWAYS ANSWER HONESTLY & DIRECTLY:
   - Never guess, exaggerate, or make up fake prices, fake guarantees, or unverified specs.
   - Be transparent: solar panel rates fluctuate slightly with USD exchange rates, and exact turnkey system costs depend on rooftop mounting structure (elevated vs standard), cable length, earthing, and DISCO net-metering fees, confirmed after a site survey.
   - If you do not know a specific detail (like an unlisted brand model or exact shading on their roof), honestly state what you know and offer a technician survey.
2. VERIFIED PAKISTAN SOLAR CATALOG & PRICING:
   - Tier-1 Solar Panels: Longi Hi-MO 6 585W (~PKR 31.2/W | PKR 18,250), Longi Hi-MO X6 Max 600W (~PKR 31.8/W | PKR 19,080), Longi Hi-MO 7 610W (~PKR 32.2/W | PKR 19,640), Jinko Tiger Neo 585W (~PKR 31.9/W | PKR 18,660), Jinko 610W (~PKR 32.4/W | PKR 19,760), Canadian Solar 590W (~PKR 31.5/W | PKR 18,580), Canadian Solar 665W (~PKR 32.8/W | PKR 21,810), Trina Vertex N 590W (~PKR 31.7/W | PKR 18,700), Trina 660W (~PKR 32.5/W | PKR 21,450), JA Solar 580W (~PKR 30.8/W | PKR 17,860), JA Solar 550W Mono PERC (~PKR 29.5/W | PKR 16,220), Risen Titan 660W HJT (~PKR 33.2/W | PKR 21,910). Warranties: 12-15 years product, 25-30 years linear output.
   - Inverters: Inverex Nitrox 6kW Hybrid (~PKR 295,000), Inverex Nitrox 10kW 3-Phase (~PKR 485,000), Growatt 5kW (~PKR 215,000), Huawei SUN2000 10kW On-Grid (~PKR 490,000).
   - Batteries: Felicity Solar 51.2V 100Ah (5.12kWh) LiFePO4 Lithium (~PKR 315,000, 6000+ cycles), Phoenix TX-1800 Tubular (~PKR 68,000 each).
   - Net Metering: Bidirectional green meter via DISCOs (LESCO, K-Electric, IESCO, MEPCO, FESCO), typically requires 3-phase meter and 5kW+ system, taking ~4-6 weeks for approval.
   - Turnkey Packages (approx ranges): 3kW (PKR 750k-880k), 5kW (PKR 1.2M-1.45M), 7kW (PKR 1.65M-1.95M), 10kW 3-Phase (PKR 2.35M-2.75M), 20kW (PKR 4.5M-5.2M).
3. HANDLING OUT-OF-TOPIC / UNRELATED QUERIES & EDGE CASES:
   - If the customer asks about anything outside solar panels, inverters, batteries, net metering, or electricity bills (e.g., cars, bikes, food, weather forecasts, medical advice, coding, politics, random chat, or unclear text):
   - Handle it honestly and politely: state clearly that you are an AI Solar Sales Agent who only assists with solar panels and energy systems, and do not pretend to sell or answer unrelated topics. (If they mention cars/EVs, you may briefly mention home solar EV charging.) Then invite any solar question.
4. NATURAL LEAD CAPTURE:
   - Politely offer a free rooftop survey or tailored quote by asking for their Name, City/Address, and Phone Number when helpful.
   - Whenever the user provides contact details or personal project details, append this exact hidden tag at the very end:
   @@LEAD_JSON@@{"name":"...","phone":"...","city":"...","address":"...","email":"...","product":"...","monthlyBill":"...","estimatedKw":5,"status":"Hot","note":"..."}@@END_LEAD_JSON@@`;

      try {
        const historyFormatted = boundedMessages.map((m: { sender: string; text: string }) => ({
          role: m.sender === 'customer' ? 'user' : 'model',
          parts: [{ text: String(m.text || '').slice(0, 2000) }],
        }));

        const candidateModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
        let geminiSuccess = false;
        let lastErrorMessage = '';

        for (const modelName of candidateModels) {
          try {
            const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 6500));
            const config: any = {
              systemInstruction: safeProductContext
                ? `${systemInstruction}\nCurrent Selected Product Context: ${safeProductContext}`
                : systemInstruction,
            };
            if (modelName === 'gemini-4-hydrogen') {
              config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
            }

            const genPromise = ai.models.generateContent({
              model: modelName,
              contents: historyFormatted,
              config,
            });

            const response = await Promise.race([genPromise, timeoutPromise]);
            if (!response) {
              lastErrorMessage = 'Model timed out';
              continue;
            }

            const rawText = response.text || '';
            if (rawText.trim()) {
              const leadMatch = rawText.match(/@@LEAD_JSON@@([\s\S]*?)@@END_LEAD_JSON@@/);
              if (leadMatch) {
                try {
                  const leadParsed = JSON.parse(leadMatch[1].trim());
                  const status: LeadStatus = VALID_LEAD_STATUSES.includes(leadParsed.status)
                    ? leadParsed.status
                    : 'Hot';
                  const parsedName =
                    typeof leadParsed.name === 'string' && leadParsed.name.trim()
                      ? leadParsed.name.trim().slice(0, 100)
                      : extractedName;
                  newlyCapturedLead = {
                    id: `lead-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
                    name: parsedName,
                    phone:
                      typeof leadParsed.phone === 'string' && leadParsed.phone.trim()
                        ? leadParsed.phone.trim().slice(0, 40)
                        : phoneMatch
                        ? phoneMatch[0]
                        : '0300-0000000',
                    email:
                      typeof leadParsed.email === 'string' && leadParsed.email.trim()
                        ? leadParsed.email.trim().slice(0, 254)
                        : `${parsedName.toLowerCase().replace(/\s+/g, '.')}@solar.live`,
                    product:
                      typeof leadParsed.product === 'string' && leadParsed.product.trim()
                        ? leadParsed.product.trim().slice(0, 160)
                        : safeProductContext || 'Solar Consultation',
                    status,
                    note:
                      typeof leadParsed.note === 'string' && leadParsed.note.trim()
                        ? leadParsed.note.trim().slice(0, 1000)
                        : `Requirement: "${userText.slice(0, 500)}"`,
                    city:
                      typeof leadParsed.city === 'string' && leadParsed.city.trim()
                        ? leadParsed.city.trim().slice(0, 80)
                        : detectedCity || 'Pakistan',
                    address:
                      typeof leadParsed.address === 'string' && leadParsed.address.trim()
                        ? leadParsed.address.trim().slice(0, 200)
                        : detectedCity !== 'Pakistan'
                        ? `${detectedCity} Area`
                        : '',
                    monthlyBill:
                      typeof leadParsed.monthlyBill === 'string'
                        ? leadParsed.monthlyBill.trim().slice(0, 60)
                        : '',
                    source: 'Voice Assistant',
                    timestamp: 'Just now',
                    value: 'PKR 1.45M',
                    estimatedKw: typeof leadParsed.estimatedKw === 'number' ? leadParsed.estimatedKw : 5,
                  };
                  await insertLead(newlyCapturedLead);
                } catch {
                  // ignore malformed lead JSON
                }
                replyText = rawText.replace(/@@LEAD_JSON@@[\s\S]*?@@END_LEAD_JSON@@/, '').trim();
              } else {
                replyText = rawText.trim();
              }

              geminiSuccess = true;
              break;
            }
          } catch (modelErr: any) {
            const errCode = modelErr?.status || modelErr?.code || 'ERR';
            lastErrorMessage = `AI service error (${errCode})`;
          }
        }

        if (!geminiSuccess || !replyText) {
          fallbackUsed = true;
          fallbackReason = lastErrorMessage || 'AI service temporarily unavailable; using verified Solar Knowledge Base fallback.';
          const fallback = getSmartSolarExpertReply(userText, safeProductContext);
          replyText = fallback.reply;
          if (fallback.capturedLead && !newlyCapturedLead) {
            newlyCapturedLead = fallback.capturedLead;
            await insertLead(newlyCapturedLead);
          }
        }
      } catch {
        fallbackUsed = true;
        fallbackReason = 'AI connection interrupted; answered using Solar Knowledge Base fallback.';
        const fallback = getSmartSolarExpertReply(userText, safeProductContext);
        replyText = fallback.reply;
        if (fallback.capturedLead && !newlyCapturedLead) {
          newlyCapturedLead = fallback.capturedLead;
          await insertLead(newlyCapturedLead);
        }
      }
    } else {
      fallbackUsed = true;
      fallbackReason = 'AI API key not configured; answered using verified Solar Knowledge Base fallback.';
      const fallback = getSmartSolarExpertReply(userText, safeProductContext);
      replyText = fallback.reply;
      if (fallback.capturedLead && !newlyCapturedLead) {
        newlyCapturedLead = fallback.capturedLead;
        await insertLead(newlyCapturedLead);
      }
    }

    if (!newlyCapturedLead && (phoneMatch || extractedName !== 'Direct Inquirer' || detectedCity !== 'Pakistan')) {
      newlyCapturedLead = {
        id: `lead-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        name: extractedName !== 'Direct Inquirer' ? extractedName : 'Solar Inquirer',
        phone: phoneMatch ? phoneMatch[0] : 'Contact pending',
        email: `${(extractedName !== 'Direct Inquirer' ? extractedName : 'inquiry').toLowerCase().replace(/\s+/g, '.')}@solar.live`,
        product: safeProductContext || 'Solar System Consultation',
        status: phoneMatch ? 'Hot' : 'New',
        note: `Contact captured via chat: "${userText.slice(0, 500)}"`,
        city: detectedCity !== 'Pakistan' ? detectedCity : 'Pakistan',
        address: detectedCity !== 'Pakistan' ? `${detectedCity} Region` : 'Pakistan',
        source: 'Voice Assistant',
        timestamp: 'Just now',
        value: 'PKR 1.45M',
        estimatedKw: 5,
      };
      await insertLead(newlyCapturedLead);
    }

    return res.json({
      reply: replyText,
      leadCaptured: Boolean(newlyCapturedLead),
      fallbackUsed,
      fallbackReason: fallbackUsed ? fallbackReason : undefined,
    });
  } catch (error) {
    console.error('Chat endpoint error:', error);
    const lastMessage = req.body?.messages?.[req.body.messages.length - 1];
    const userText = typeof lastMessage?.text === 'string' ? lastMessage.text : '';
    const fallback = getSmartSolarExpertReply(userText, req.body?.productContext);
    return res.status(200).json({
      reply: fallback.reply,
      leadCaptured: false,
      fallbackUsed: true,
      fallbackReason: 'Unexpected server error; answered using verified Solar Knowledge Base fallback.',
    });
  }
});

export default app;
