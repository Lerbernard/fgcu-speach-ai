"use client";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { TOPIC_ICONS, TOPIC_TEXT } from "./topics-i18n";

// Point this at your backend. Set NEXT_PUBLIC_API_BASE in Vercel (e.g.
// https://your-space.hf.space). Falls back to localhost:8080 for local dev.
const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "http://localhost:8080";
// Cloudflare Turnstile public site key. Leave empty for local dev: the page then
// asks /api/verify for a session without a challenge, which that route only
// grants in development. Set NEXT_PUBLIC_TURNSTILE_SITEKEY in .env.local.
const TURNSTILE_SITEKEY = process.env.NEXT_PUBLIC_TURNSTILE_SITEKEY || "";
const SESSION_KEY = "eagle_verify_session";

// Input limits shared with the backend (it enforces its own caps too).
const QUESTION_MAX = 1000;
const QUESTION_HINT_AT = 900; // show the remaining-characters hint from here on
const REPORT_MAX = 4000;
const RECORDING_MAX_MS = 60_000; // voice questions auto-stop after 60 seconds

// A saved session "<exp>.<sig>" that is still valid for a few seconds, or "".
function readSavedSession(): string {
  try {
    const saved = localStorage.getItem(SESSION_KEY) || "";
    if (saved) {
      const exp = parseInt(saved.split(".")[0], 10);
      if (exp && exp * 1000 > Date.now() + 5000) return saved;
      localStorage.removeItem(SESSION_KEY); // expired
    }
  } catch { /* ignore */ }
  return "";
}

// Random id generator kept at module scope so the impure calls (randomUUID /
// Date.now / Math.random) are not flagged as called during render.
function newId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

// A stable, anonymous per-device id used to group a computer's questions in the
// usage logs. Generated once and kept in localStorage; not tied to any identity.
function getClientId(): string {
  if (typeof window === "undefined") return "";
  try {
    let id = localStorage.getItem("eagle_client_id");
    if (!id) {
      id = newId();
      localStorage.setItem("eagle_client_id", id);
    }
    return id;
  } catch {
    return "";
  }
}

// Detect the visitor's platform + browser from the user agent, for the usage
// dashboard. Best-effort and coarse (no fingerprinting) — just enough to label
// devices like "Windows" / "iPhone" and browsers like "Chrome" / "Safari".
function getDeviceInfo(): { platform: string; browser: string } {
  if (typeof navigator === "undefined") return { platform: "Unknown", browser: "Unknown" };
  const ua = navigator.userAgent || "";
  let platform = "Unknown";
  if (/iPhone/i.test(ua)) platform = "iPhone";
  else if (/iPad/i.test(ua)) platform = "iPad";
  else if (/Android/i.test(ua)) platform = "Android";
  else if (/Windows/i.test(ua)) platform = "Windows";
  else if (/Macintosh|Mac OS X/i.test(ua)) platform = "Mac";
  else if (/CrOS/i.test(ua)) platform = "ChromeOS";
  else if (/Linux/i.test(ua)) platform = "Linux";
  let browser = "Unknown";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/SamsungBrowser/i.test(ua)) browser = "Samsung";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Chrome\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua)) browser = "Safari";
  return { platform, browser };
}

type Phase = "idle" | "arming" | "recording" | "transcribing" | "thinking" | "speaking";

// Languages the assistant supports: English name (sent to backend) + native label.
const LANGUAGES: { name: string; native: string }[] = [
  { name: "English", native: "English" },
  { name: "Spanish", native: "Español" },
  { name: "Portuguese", native: "Português" },
  { name: "French", native: "Français" },
  { name: "German", native: "Deutsch" },
  { name: "Italian", native: "Italiano" },
  { name: "Russian", native: "Русский" },
  { name: "Ukrainian", native: "Українська" },
  { name: "Polish", native: "Polski" },
  { name: "Greek", native: "Ελληνικά" },
  { name: "Dutch", native: "Nederlands" },
  { name: "Swedish", native: "Svenska" },
  { name: "Turkish", native: "Türkçe" },
  { name: "Chinese", native: "中文" },
  { name: "Tagalog", native: "Tagalog" },
  { name: "Hindi", native: "हिन्दी" },
  { name: "Tamil", native: "தமிழ்" },
  { name: "Korean", native: "한국어" },
  { name: "Japanese", native: "日本語" },
  { name: "Arabic", native: "العربية" },
];

// UI text in every supported language. The whole interface switches to the
// active language (selected, or detected from the last question).
type UIStrings = {
  eyebrow: string;
  title1: string;
  titleAccent: string;
  sub: string;
  autoLabel: string;
  speakIn: string;
  writeIn: string;
  tapToAsk: string;
  getReady: string;
  speakNow: string;
  reading: string;
  thinking: string;
  speaking: string;
  youAsked: string;
  eagle: string;
  replay: string;
  voiceUnavailable: string;
  micError: string;
  noCatch: string;
  backendError: string;
  voiceTab: string;
  textTab: string;
  typePlaceholder: string;
  send: string;
  newChat: string;
  home: string;
  slowDown: string;
};

const UI: Record<string, UIStrings> = {
  English: { eyebrow: "U.A. Whitaker College of Engineering", title1: "Ask the ", titleAccent: "Eagle", sub: "Your voice assistant for courses, faculty, advising, and campus life, in your language.", autoLabel: "Detect language automatically", speakIn: "I'll speak in", writeIn: "I'll be writing in", tapToAsk: "Tap to ask", getReady: "Get ready", speakNow: "Speak now, tap again to send", reading: "Reading your question", thinking: "Finding the answer", speaking: "Speaking", youAsked: "You asked", eagle: "Eagle", replay: "replay", voiceUnavailable: "Voice playback is unavailable right now, but here's the answer above.", micError: "Couldn't reach your microphone. Check that your browser has mic permission.", noCatch: "I didn't catch that. Try again and speak a little closer to the mic.", backendError: "The assistant is temporarily unavailable. Please try again in a moment.", voiceTab: "Voice", textTab: "Text", typePlaceholder: "Type your question", send: "Send", newChat: "New chat", home: "Home", slowDown: "You're sending questions too fast. Please wait a moment and try again." },
  Spanish: { eyebrow: "Facultad de Ingeniería U.A. Whitaker", title1: "Pregúntale al ", titleAccent: "Águila", sub: "Tu asistente de voz para cursos, profesores, asesoría y vida universitaria, en tu idioma.", autoLabel: "Detectar idioma automáticamente", speakIn: "Hablaré en", writeIn: "Escribiré en", tapToAsk: "Toca para preguntar", getReady: "Prepárate", speakNow: "Habla ahora, toca de nuevo para enviar", reading: "Leyendo tu pregunta", thinking: "Buscando la respuesta", speaking: "Hablando", youAsked: "Preguntaste", eagle: "Águila", replay: "repetir", voiceUnavailable: "La reproducción de voz no está disponible ahora, pero aquí está la respuesta.", micError: "No se pudo acceder al micrófono. Verifica los permisos del navegador.", noCatch: "No te entendí. Inténtalo de nuevo y habla más cerca del micrófono.", backendError: "El asistente no está disponible en este momento. Inténtalo de nuevo en un momento.", voiceTab: "Voz", textTab: "Texto", typePlaceholder: "Escribe tu pregunta", send: "Enviar", newChat: "Nuevo chat", home: "Inicio", slowDown: "Estás enviando preguntas demasiado rápido. Espera un momento e inténtalo de nuevo." },
  Portuguese: { eyebrow: "Faculdade de Engenharia U.A. Whitaker", title1: "Pergunte à ", titleAccent: "Águia", sub: "Seu assistente de voz para cursos, professores, orientação e vida no campus, no seu idioma.", autoLabel: "Detectar idioma automaticamente", speakIn: "Vou falar em", writeIn: "Vou escrever em", tapToAsk: "Toque para perguntar", getReady: "Prepare-se", speakNow: "Fale agora, toque novamente para enviar", reading: "Lendo sua pergunta", thinking: "Procurando a resposta", speaking: "Falando", youAsked: "Você perguntou", eagle: "Águia", replay: "repetir", voiceUnavailable: "A reprodução de voz não está disponível agora, mas aqui está a resposta acima.", micError: "Não foi possível acessar o microfone. Verifique as permissões do navegador.", noCatch: "Não entendi. Tente novamente e fale mais perto do microfone.", backendError: "O assistente está temporariamente indisponível. Tente novamente em instantes.", voiceTab: "Voz", textTab: "Texto", typePlaceholder: "Digite sua pergunta", send: "Enviar", newChat: "Nova conversa", home: "Início", slowDown: "Você está enviando perguntas rápido demais. Aguarde um momento e tente novamente." },
  French: { eyebrow: "Faculté d'Ingénierie U.A. Whitaker", title1: "Demandez à l'", titleAccent: "Aigle", sub: "Votre assistant vocal pour les cours, les professeurs, l'orientation et la vie sur le campus, dans votre langue.", autoLabel: "Détecter la langue automatiquement", speakIn: "Je parlerai en", writeIn: "J'écrirai en", tapToAsk: "Touchez pour demander", getReady: "Préparez-vous", speakNow: "Parlez maintenant, touchez à nouveau pour envoyer", reading: "Lecture de votre question", thinking: "Recherche de la réponse", speaking: "En train de parler", youAsked: "Vous avez demandé", eagle: "Aigle", replay: "rejouer", voiceUnavailable: "La lecture vocale n'est pas disponible pour le moment, mais voici la réponse ci-dessus.", micError: "Impossible d'accéder au microphone. Vérifiez les autorisations du navigateur.", noCatch: "Je n'ai pas compris. Réessayez en parlant plus près du micro.", backendError: "L'assistant est temporairement indisponible. Veuillez réessayer dans un instant.", voiceTab: "Voix", textTab: "Texte", typePlaceholder: "Tapez votre question", send: "Envoyer", newChat: "Nouvelle conversation", home: "Accueil", slowDown: "Vous envoyez des questions trop vite. Patientez un instant et réessayez." },
  German: { eyebrow: "U.A. Whitaker College of Engineering", title1: "Frag den ", titleAccent: "Adler", sub: "Dein Sprachassistent für Kurse, Dozenten, Beratung und Campusleben, in deiner Sprache.", autoLabel: "Sprache automatisch erkennen", speakIn: "Ich spreche in", writeIn: "Ich schreibe auf", tapToAsk: "Zum Fragen tippen", getReady: "Mach dich bereit", speakNow: "Sprich jetzt, tippe erneut zum Senden", reading: "Deine Frage wird gelesen", thinking: "Antwort wird gesucht", speaking: "Spricht", youAsked: "Du hast gefragt", eagle: "Adler", replay: "wiederholen", voiceUnavailable: "Sprachwiedergabe ist gerade nicht verfügbar, aber hier ist die Antwort oben.", micError: "Mikrofon nicht erreichbar. Prüfe die Mikrofonberechtigung des Browsers.", noCatch: "Das habe ich nicht verstanden. Versuche es näher am Mikrofon erneut.", backendError: "Der Assistent ist vorübergehend nicht verfügbar. Bitte versuche es gleich noch einmal.", voiceTab: "Stimme", textTab: "Text", typePlaceholder: "Gib deine Frage ein", send: "Senden", newChat: "Neuer Chat", home: "Startseite", slowDown: "Du sendest Fragen zu schnell. Bitte warte einen Moment und versuche es erneut." },
  Italian: { eyebrow: "Facoltà di Ingegneria U.A. Whitaker", title1: "Chiedi all'", titleAccent: "Aquila", sub: "Il tuo assistente vocale per corsi, docenti, orientamento e vita del campus, nella tua lingua.", autoLabel: "Rileva lingua automaticamente", speakIn: "Parlerò in", writeIn: "Scriverò in", tapToAsk: "Tocca per chiedere", getReady: "Preparati", speakNow: "Parla ora, tocca di nuovo per inviare", reading: "Lettura della tua domanda", thinking: "Ricerca della risposta", speaking: "Sto parlando", youAsked: "Hai chiesto", eagle: "Aquila", replay: "riascolta", voiceUnavailable: "La riproduzione vocale non è disponibile ora, ma ecco la risposta sopra.", micError: "Impossibile accedere al microfono. Controlla i permessi del browser.", noCatch: "Non ho capito. Riprova parlando più vicino al microfono.", backendError: "L'assistente non è momentaneamente disponibile. Riprova tra un momento.", voiceTab: "Voce", textTab: "Testo", typePlaceholder: "Scrivi la tua domanda", send: "Invia", newChat: "Nuova chat", home: "Home", slowDown: "Stai inviando domande troppo velocemente. Attendi un momento e riprova." },
  Russian: { eyebrow: "Инженерный колледж U.A. Whitaker", title1: "Спроси ", titleAccent: "Орла", sub: "Ваш голосовой помощник по курсам, преподавателям, консультациям и студенческой жизни, на вашем языке.", autoLabel: "Определять язык автоматически", speakIn: "Я буду говорить на", writeIn: "Я буду писать на", tapToAsk: "Нажмите, чтобы спросить", getReady: "Приготовьтесь", speakNow: "Говорите, нажмите снова для отправки", reading: "Читаю ваш вопрос", thinking: "Ищу ответ", speaking: "Говорю", youAsked: "Вы спросили", eagle: "Орёл", replay: "повтор", voiceUnavailable: "Воспроизведение голоса сейчас недоступно, но ответ выше.", micError: "Не удалось получить доступ к микрофону. Проверьте разрешения браузера.", noCatch: "Я не расслышал. Попробуйте снова, ближе к микрофону.", backendError: "Ассистент временно недоступен. Пожалуйста, попробуйте снова через мгновение.", voiceTab: "Голос", textTab: "Текст", typePlaceholder: "Введите ваш вопрос", send: "Отправить", newChat: "Новый чат", home: "Главная", slowDown: "Вы отправляете вопросы слишком быстро. Подождите немного и попробуйте снова." },
  Ukrainian: { eyebrow: "Інженерний коледж U.A. Whitaker", title1: "Запитай ", titleAccent: "Орла", sub: "Ваш голосовий помічник з курсів, викладачів, консультацій та студентського життя, вашою мовою.", autoLabel: "Визначати мову автоматично", speakIn: "Я говоритиму", writeIn: "Я писатиму", tapToAsk: "Натисніть, щоб запитати", getReady: "Приготуйтеся", speakNow: "Говоріть, натисніть знову для надсилання", reading: "Читаю ваше запитання", thinking: "Шукаю відповідь", speaking: "Говорю", youAsked: "Ви запитали", eagle: "Орел", replay: "повтор", voiceUnavailable: "Відтворення голосу зараз недоступне, але відповідь вище.", micError: "Не вдалося отримати доступ до мікрофона. Перевірте дозволи браузера.", noCatch: "Я не розчув. Спробуйте ще раз, ближче до мікрофона.", backendError: "Асистент тимчасово недоступний. Спробуйте ще раз за мить.", voiceTab: "Голос", textTab: "Текст", typePlaceholder: "Введіть ваше запитання", send: "Надіслати", newChat: "Новий чат", home: "Головна", slowDown: "Ви надсилаєте запитання надто швидко. Зачекайте трохи і спробуйте ще раз." },
  Polish: { eyebrow: "Wydział Inżynierii U.A. Whitaker", title1: "Zapytaj ", titleAccent: "Orła", sub: "Twój asystent głosowy do kursów, wykładowców, doradztwa i życia studenckiego, w twoim języku.", autoLabel: "Wykrywaj język automatycznie", speakIn: "Będę mówić po", writeIn: "Będę pisać po", tapToAsk: "Dotknij, aby zapytać", getReady: "Przygotuj się", speakNow: "Mów teraz, dotknij ponownie, aby wysłać", reading: "Czytam twoje pytanie", thinking: "Szukam odpowiedzi", speaking: "Mówię", youAsked: "Zapytałeś", eagle: "Orzeł", replay: "powtórz", voiceUnavailable: "Odtwarzanie głosu jest teraz niedostępne, ale odpowiedź jest powyżej.", micError: "Nie można uzyskać dostępu do mikrofonu. Sprawdź uprawnienia przeglądarki.", noCatch: "Nie zrozumiałem. Spróbuj ponownie, mówiąc bliżej mikrofonu.", backendError: "Asystent jest chwilowo niedostępny. Spróbuj ponownie za chwilę.", voiceTab: "Głos", textTab: "Tekst", typePlaceholder: "Wpisz swoje pytanie", send: "Wyślij", newChat: "Nowy czat", home: "Strona główna", slowDown: "Wysyłasz pytania zbyt szybko. Poczekaj chwilę i spróbuj ponownie." },
  Greek: { eyebrow: "Πολυτεχνική Σχολή U.A. Whitaker", title1: "Ρώτησε τον ", titleAccent: "Αετό", sub: "Ο φωνητικός σου βοηθός για μαθήματα, καθηγητές, συμβουλευτική και ζωή στην πανεπιστημιούπολη, στη γλώσσα σου.", autoLabel: "Αυτόματη ανίχνευση γλώσσας", speakIn: "Θα μιλήσω στα", writeIn: "Θα γράψω στα", tapToAsk: "Πάτησε για ερώτηση", getReady: "Ετοιμάσου", speakNow: "Μίλα τώρα, πάτησε ξανά για αποστολή", reading: "Διαβάζω την ερώτησή σου", thinking: "Ψάχνω την απάντηση", speaking: "Μιλάω", youAsked: "Ρώτησες", eagle: "Αετός", replay: "επανάληψη", voiceUnavailable: "Η φωνητική αναπαραγωγή δεν είναι διαθέσιμη τώρα, αλλά η απάντηση είναι παραπάνω.", micError: "Δεν ήταν δυνατή η πρόσβαση στο μικρόφωνο. Έλεγξε τα δικαιώματα του προγράμματος περιήγησης.", noCatch: "Δεν κατάλαβα. Δοκίμασε ξανά πιο κοντά στο μικρόφωνο.", backendError: "Ο βοηθός δεν είναι προσωρινά διαθέσιμος. Δοκιμάστε ξανά σε λίγο.", voiceTab: "Φωνή", textTab: "Κείμενο", typePlaceholder: "Πληκτρολόγησε την ερώτησή σου", send: "Αποστολή", newChat: "Νέα συνομιλία", home: "Αρχική", slowDown: "Στέλνετε ερωτήσεις πολύ γρήγορα. Περιμένετε λίγο και δοκιμάστε ξανά." },
  Dutch: { eyebrow: "U.A. Whitaker Faculteit Techniek", title1: "Vraag de Adelaar", titleAccent: "", sub: "Je spraakassistent voor cursussen, docenten, advies en campusleven, in jouw taal.", autoLabel: "Taal automatisch detecteren", speakIn: "Ik spreek in het", writeIn: "Ik schrijf in het", tapToAsk: "Tik om te vragen", getReady: "Maak je klaar", speakNow: "Spreek nu, tik nogmaals om te verzenden", reading: "Je vraag wordt gelezen", thinking: "De antwoord zoeken", speaking: "Aan het spreken", youAsked: "Je vroeg", eagle: "Adelaar", replay: "opnieuw", voiceUnavailable: "Spraakweergave is nu niet beschikbaar, maar hier is het antwoord hierboven.", micError: "Kan de microfoon niet bereiken. Controleer de microfoontoestemming van de browser.", noCatch: "Ik verstond het niet. Probeer het opnieuw dichter bij de microfoon.", backendError: "De assistent is tijdelijk niet beschikbaar. Probeer het zo opnieuw.", voiceTab: "Stem", textTab: "Tekst", typePlaceholder: "Typ je vraag", send: "Versturen", newChat: "Nieuwe chat", home: "Home", slowDown: "Je stuurt te snel vragen. Wacht even en probeer het opnieuw." },
  Swedish: { eyebrow: "U.A. Whitaker Ingenjörshögskola", title1: "Fråga ", titleAccent: "Örnen", sub: "Din röstassistent för kurser, lärare, rådgivning och campusliv, på ditt språk.", autoLabel: "Identifiera språk automatiskt", speakIn: "Jag talar på", writeIn: "Jag skriver på", tapToAsk: "Tryck för att fråga", getReady: "Gör dig redo", speakNow: "Tala nu, tryck igen för att skicka", reading: "Läser din fråga", thinking: "Söker svaret", speaking: "Talar", youAsked: "Du frågade", eagle: "Örn", replay: "spela upp", voiceUnavailable: "Röståtergivning är inte tillgänglig just nu, men här är svaret ovan.", micError: "Kunde inte nå mikrofonen. Kontrollera webbläsarens mikrofonbehörighet.", noCatch: "Jag uppfattade inte det. Försök igen närmare mikrofonen.", backendError: "Assistenten är tillfälligt otillgänglig. Försök igen om en stund.", voiceTab: "Röst", textTab: "Text", typePlaceholder: "Skriv din fråga", send: "Skicka", newChat: "Ny chatt", home: "Hem", slowDown: "Du skickar frågor för snabbt. Vänta ett ögonblick och försök igen." },
  Turkish: { eyebrow: "U.A. Whitaker Mühendislik Fakültesi", title1: "Kartal'a Sor", titleAccent: "", sub: "Dersler, öğretim üyeleri, danışmanlık ve kampüs yaşamı için sesli asistanınız, kendi dilinizde.", autoLabel: "Dili otomatik algıla", speakIn: "Şu dilde konuşacağım:", writeIn: "Şu dilde yazacağım:", tapToAsk: "Sormak için dokun", getReady: "Hazır ol", speakNow: "Şimdi konuş, göndermek için tekrar dokun", reading: "Sorunuz okunuyor", thinking: "Cevap aranıyor", speaking: "Konuşuyor", youAsked: "Sordunuz", eagle: "Kartal", replay: "tekrar", voiceUnavailable: "Sesli oynatma şu anda kullanılamıyor, ancak cevap yukarıda.", micError: "Mikrofona erişilemedi. Tarayıcı mikrofon iznini kontrol edin.", noCatch: "Anlayamadım. Mikrofona daha yakın konuşarak tekrar deneyin.", backendError: "Asistan geçici olarak kullanılamıyor. Lütfen birazdan tekrar deneyin.", voiceTab: "Ses", textTab: "Metin", typePlaceholder: "Sorunuzu yazın", send: "Gönder", newChat: "Yeni sohbet", home: "Ana sayfa", slowDown: "Soruları çok hızlı gönderiyorsunuz. Lütfen biraz bekleyip tekrar deneyin." },
  Chinese: { eyebrow: "U.A. Whitaker 工程学院", title1: "询问", titleAccent: "雄鹰", sub: "您的语音助手，用您的语言提供课程、教师、咨询和校园生活信息。", autoLabel: "自动检测语言", speakIn: "我将使用", writeIn: "我将书写", tapToAsk: "点击提问", getReady: "准备好", speakNow: "现在说话，再次点击发送", reading: "正在读取您的问题", thinking: "正在寻找答案", speaking: "正在说话", youAsked: "您问", eagle: "雄鹰", replay: "重播", voiceUnavailable: "目前无法进行语音播放，但答案在上方。", micError: "无法访问麦克风。请检查浏览器的麦克风权限。", noCatch: "我没听清。请靠近麦克风再试一次。", backendError: "助手暂时无法使用，请稍后再试。", voiceTab: "语音", textTab: "文字", typePlaceholder: "输入您的问题", send: "发送", newChat: "新对话", home: "主页", slowDown: "您提问的速度太快了。请稍等片刻后再试。" },
  Tagalog: { eyebrow: "U.A. Whitaker College of Engineering", title1: "Tanungin ang ", titleAccent: "Agila", sub: "Ang iyong voice assistant para sa mga kurso, guro, payo, at buhay sa campus, sa iyong wika.", autoLabel: "Awtomatikong tukuyin ang wika", speakIn: "Magsasalita ako sa", writeIn: "Magsusulat ako sa", tapToAsk: "I-tap para magtanong", getReady: "Maghanda", speakNow: "Magsalita na, i-tap ulit para ipadala", reading: "Binabasa ang iyong tanong", thinking: "Hinahanap ang sagot", speaking: "Nagsasalita", youAsked: "Tinanong mo", eagle: "Agila", replay: "ulitin", voiceUnavailable: "Hindi available ang voice playback ngayon, pero nasa itaas ang sagot.", micError: "Hindi maabot ang mikropono. Tingnan ang pahintulot ng browser.", noCatch: "Hindi kita narinig. Subukan ulit nang mas malapit sa mikropono.", backendError: "Pansamantalang hindi available ang assistant. Pakisubukan muli maya-maya.", voiceTab: "Boses", textTab: "Teksto", typePlaceholder: "I-type ang iyong tanong", send: "Ipadala", newChat: "Bagong chat", home: "Home", slowDown: "Masyado kang mabilis magpadala ng mga tanong. Maghintay sandali at subukang muli." },
  Hindi: { eyebrow: "U.A. Whitaker इंजीनियरिंग कॉलेज", title1: "ईगल से पूछें", titleAccent: "", sub: "पाठ्यक्रमों, शिक्षकों, सलाह और कैंपस जीवन के लिए आपका वॉयस असिस्टेंट, आपकी भाषा में।", autoLabel: "भाषा स्वचालित रूप से पहचानें", speakIn: "मैं बोलूंगा", writeIn: "मैं लिखूंगा", tapToAsk: "पूछने के लिए टैप करें", getReady: "तैयार हो जाइए", speakNow: "अब बोलें, भेजने के लिए फिर से टैप करें", reading: "आपका प्रश्न पढ़ रहे हैं", thinking: "उत्तर खोज रहे हैं", speaking: "बोल रहे हैं", youAsked: "आपने पूछा", eagle: "ईगल", replay: "फिर से चलाएं", voiceUnavailable: "वॉयस प्लेबैक अभी उपलब्ध नहीं है, लेकिन उत्तर ऊपर है।", micError: "माइक्रोफ़ोन तक नहीं पहुंच सके। ब्राउज़र की माइक अनुमति जांचें।", noCatch: "मैं समझ नहीं पाया। माइक के पास बोलकर फिर से कोशिश करें।", backendError: "सहायक अभी अस्थायी रूप से अनुपलब्ध है। कृपया थोड़ी देर में पुनः प्रयास करें।", voiceTab: "आवाज़", textTab: "टेक्स्ट", typePlaceholder: "अपना प्रश्न लिखें", send: "भेजें", newChat: "नई चैट", home: "होम", slowDown: "आप बहुत तेज़ी से प्रश्न भेज रहे हैं। कृपया थोड़ी देर रुककर फिर से प्रयास करें।" },
  Tamil: { eyebrow: "U.A. Whitaker பொறியியல் கல்லூரி", title1: "கழுகிடம் கேள்", titleAccent: "", sub: "படிப்புகள், ஆசிரியர்கள், ஆலோசனை மற்றும் வளாக வாழ்க்கைக்கான உங்கள் குரல் உதவியாளர், உங்கள் மொழியில்.", autoLabel: "மொழியைத் தானாகக் கண்டறி", speakIn: "நான் பேசுவேன்", writeIn: "நான் எழுதுவேன்", tapToAsk: "கேட்க தட்டவும்", getReady: "தயாராகுங்கள்", speakNow: "இப்போது பேசுங்கள், அனுப்ப மீண்டும் தட்டவும்", reading: "உங்கள் கேள்வியைப் படிக்கிறது", thinking: "பதிலைத் தேடுகிறது", speaking: "பேசுகிறது", youAsked: "நீங்கள் கேட்டீர்கள்", eagle: "கழுகு", replay: "மீண்டும்", voiceUnavailable: "குரல் இப்போது கிடைக்கவில்லை, ஆனால் பதில் மேலே உள்ளது.", micError: "மைக்ரோஃபோனை அணுக முடியவில்லை. உலாவியின் அனुமதியைச் சரிபார்க்கவும்.", noCatch: "எனக்குப் புரியவில்லை. மைக்கிற்கு அருகில் மீண்டும் முயற்சிக்கவும்.", backendError: "உதவியாளர் தற்காலிகமாக கிடைக்கவில்லை. சிறிது நேரத்தில் மீண்டும் முயற்சிக்கவும்.", voiceTab: "குரல்", textTab: "உரை", typePlaceholder: "உங்கள் கேள்வியைத் தட்டச்சு செய்யவும்", send: "அனுப்பு", newChat: "புதிய அரட்டை", home: "முகப்பு", slowDown: "நீங்கள் மிக விரைவாகக் கேள்விகளை அனுப்புகிறீர்கள். சிறிது நேரம் காத்திருந்து மீண்டும் முயற்சிக்கவும்." },
  Korean: { eyebrow: "U.A. Whitaker 공과대학", title1: "이글에게 물어보세요", titleAccent: "", sub: "강좌, 교수진, 상담, 캠퍼스 생활을 위한 당신의 언어로 된 음성 도우미.", autoLabel: "언어 자동 감지", speakIn: "다음 언어로 말합니다:", writeIn: "다음 언어로 작성합니다:", tapToAsk: "탭하여 질문", getReady: "준비하세요", speakNow: "지금 말하세요, 보내려면 다시 탭하세요", reading: "질문을 읽는 중", thinking: "답을 찾는 중", speaking: "말하는 중", youAsked: "질문하셨습니다", eagle: "이글", replay: "다시 재생", voiceUnavailable: "지금은 음성 재생을 사용할 수 없지만 위에 답변이 있습니다.", micError: "마이크에 접근할 수 없습니다. 브라우저의 마이크 권한을 확인하세요.", noCatch: "잘 못 들었습니다. 마이크에 더 가까이서 다시 시도하세요.", backendError: "어시스턴트를 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.", voiceTab: "음성", textTab: "텍스트", typePlaceholder: "질문을 입력하세요", send: "보내기", newChat: "새 대화", home: "홈", slowDown: "질문을 너무 빠르게 보내고 있습니다. 잠시 후 다시 시도해 주세요." },
  Japanese: { eyebrow: "U.A. Whitaker 工学部", title1: "イーグルに聞いてみよう", titleAccent: "", sub: "コース、教員、アドバイス、キャンパスライフのための、あなたの言語の音声アシスタント。", autoLabel: "言語を自動検出", speakIn: "次の言語で話します:", writeIn: "次の言語で書きます:", tapToAsk: "タップして質問", getReady: "準備して", speakNow: "今話してください、もう一度タップで送信", reading: "質問を読んでいます", thinking: "答えを探しています", speaking: "話しています", youAsked: "あなたの質問", eagle: "イーグル", replay: "再生", voiceUnavailable: "現在音声再生は利用できませんが、上に回答があります。", micError: "マイクにアクセスできません。ブラウザのマイク許可を確認してください。", noCatch: "聞き取れませんでした。マイクに近づいてもう一度お試しください。", backendError: "アシスタントは一時的に利用できません。しばらくしてからもう一度お試しください。", voiceTab: "音声", textTab: "テキスト", typePlaceholder: "質問を入力してください", send: "送信", newChat: "新しいチャット", home: "ホーム", slowDown: "質問の送信が速すぎます。少し待ってからもう一度お試しください。" },
  Arabic: { eyebrow: "كلية الهندسة U.A. Whitaker", title1: "اسأل ", titleAccent: "النسر", sub: "مساعدك الصوتي للمقررات والأساتذة والإرشاد والحياة الجامعية، بلغتك.", autoLabel: "اكتشاف اللغة تلقائيًا", speakIn: "سأتحدث بـ", writeIn: "سأكتب بـ", tapToAsk: "اضغط للسؤال", getReady: "استعد", speakNow: "تحدث الآن، اضغط مرة أخرى للإرسال", reading: "جارٍ قراءة سؤالك", thinking: "جارٍ البحث عن الإجابة", speaking: "يتحدث", youAsked: "لقد سألت", eagle: "النسر", replay: "إعادة", voiceUnavailable: "تشغيل الصوت غير متاح الآن، لكن الإجابة في الأعلى.", micError: "تعذر الوصول إلى الميكروفون. تحقق من أذونات المتصفح.", noCatch: "لم أسمع ذلك. حاول مرة أخرى بالقرب من الميكروفون.", backendError: "المساعد غير متوفر مؤقتًا. يرجى المحاولة مرة أخرى بعد قليل.", voiceTab: "صوت", textTab: "نص", typePlaceholder: "اكتب سؤالك", send: "إرسال", newChat: "محادثة جديدة", home: "الرئيسية", slowDown: "أنت ترسل الأسئلة بسرعة كبيرة. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى." },
};

// Map a backend-detected language name to our UI keys (handles the combined case).
function normalizeLang(name: string): string {
  if (!name) return "English";
  if (name.includes("Russian") || name.includes("Ukrainian")) return "Russian";
  return UI[name] ? name : "English";
}

const RTL = new Set(["Arabic", "Hebrew"]);

// Light/dark toggle. Mirrors the welcome page; sets data-theme on <html> and
// remembers the choice. The no-flash script in layout.tsx applies it on load.
const SunIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </svg>
);
const MoonIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
  </svg>
);

function ThemeToggle() {
  const [theme, setTheme] = useState<"light" | "dark">("dark");
  useEffect(() => {
    // Read the theme the no-flash script already applied. Done post-mount
    // (not in render) to avoid a hydration mismatch; the sync setState here is intentional.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTheme(
      (document.documentElement.getAttribute("data-theme") as
        | "light"
        | "dark") || "dark"
    );
  }, []);
  function toggle() {
    const cur =
      document.documentElement.getAttribute("data-theme") === "light"
        ? "light"
        : "dark";
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    setTheme(next);
    try {
      localStorage.setItem("eagle-theme", next);
    } catch {
      /* storage may be unavailable; theme still applies this session */
    }
  }
  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={toggle}
      aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
    >
      <span className="theme-thumb">{theme === "dark" ? <MoonIcon /> : <SunIcon />}</span>
    </button>
  );
}

// The topics popup content (icons + 20-language text) now lives in
// ./topics-i18n.tsx, imported at the top of this file.

// Report-an-issue modal strings in all 20 languages. Machine-assisted; flag for
// native review like the rest of the translations.
type ReportStrings = {
  report: string; sub: string; placeholder: string; send: string;
  sending: string; error: string; thanks: string; thanksSub: string; close: string;
};
const REPORT_TEXT: Record<string, ReportStrings> = {
  English:    { report: "Report an issue", sub: "Tell us what went wrong: a wrong answer, a bug, anything.", placeholder: "Describe the issue...", send: "Send report", sending: "Sending...", error: "Could not send. Please try again.", thanks: "Thanks for the report.", thanksSub: "You can close this now.", close: "Close" },
  Spanish:    { report: "Reportar un problema", sub: "Cuéntanos qué salió mal: una respuesta incorrecta, un error, lo que sea.", placeholder: "Describe el problema...", send: "Enviar reporte", sending: "Enviando...", error: "No se pudo enviar. Inténtalo de nuevo.", thanks: "Gracias por el reporte.", thanksSub: "Ya puedes cerrar esto.", close: "Cerrar" },
  Portuguese: { report: "Relatar um problema", sub: "Conte-nos o que deu errado: uma resposta errada, um bug, qualquer coisa.", placeholder: "Descreva o problema...", send: "Enviar relato", sending: "Enviando...", error: "Não foi possível enviar. Tente novamente.", thanks: "Obrigado pelo relato.", thanksSub: "Você já pode fechar isto.", close: "Fechar" },
  French:     { report: "Signaler un problème", sub: "Dites-nous ce qui n'a pas marché : une mauvaise réponse, un bug, n'importe quoi.", placeholder: "Décrivez le problème...", send: "Envoyer le signalement", sending: "Envoi...", error: "Échec de l'envoi. Veuillez réessayer.", thanks: "Merci pour le signalement.", thanksSub: "Vous pouvez fermer cette fenêtre.", close: "Fermer" },
  German:     { report: "Problem melden", sub: "Sag uns, was schiefgelaufen ist: eine falsche Antwort, ein Fehler, alles.", placeholder: "Beschreibe das Problem...", send: "Meldung senden", sending: "Senden...", error: "Senden fehlgeschlagen. Bitte versuche es erneut.", thanks: "Danke für die Meldung.", thanksSub: "Du kannst dies jetzt schließen.", close: "Schließen" },
  Italian:    { report: "Segnala un problema", sub: "Dicci cosa non ha funzionato: una risposta sbagliata, un bug, qualsiasi cosa.", placeholder: "Descrivi il problema...", send: "Invia segnalazione", sending: "Invio...", error: "Invio non riuscito. Riprova.", thanks: "Grazie per la segnalazione.", thanksSub: "Ora puoi chiudere.", close: "Chiudi" },
  Russian:    { report: "Сообщить о проблеме", sub: "Расскажите, что пошло не так: неверный ответ, ошибка, что угодно.", placeholder: "Опишите проблему...", send: "Отправить", sending: "Отправка...", error: "Не удалось отправить. Попробуйте снова.", thanks: "Спасибо за сообщение.", thanksSub: "Теперь можно закрыть.", close: "Закрыть" },
  Ukrainian:  { report: "Повідомити про проблему", sub: "Розкажіть, що пішло не так: неправильна відповідь, помилка, будь-що.", placeholder: "Опишіть проблему...", send: "Надіслати", sending: "Надсилання...", error: "Не вдалося надіслати. Спробуйте ще раз.", thanks: "Дякуємо за повідомлення.", thanksSub: "Тепер можна закрити.", close: "Закрити" },
  Polish:     { report: "Zgłoś problem", sub: "Napisz, co poszło nie tak: błędna odpowiedź, usterka, cokolwiek.", placeholder: "Opisz problem...", send: "Wyślij zgłoszenie", sending: "Wysyłanie...", error: "Nie udało się wysłać. Spróbuj ponownie.", thanks: "Dziękujemy za zgłoszenie.", thanksSub: "Możesz teraz zamknąć.", close: "Zamknij" },
  Greek:      { report: "Αναφορά προβλήματος", sub: "Πείτε μας τι πήγε στραβά: μια λάθος απάντηση, ένα σφάλμα, οτιδήποτε.", placeholder: "Περιγράψτε το πρόβλημα...", send: "Αποστολή αναφοράς", sending: "Αποστολή...", error: "Η αποστολή απέτυχε. Δοκιμάστε ξανά.", thanks: "Ευχαριστούμε για την αναφορά.", thanksSub: "Μπορείτε να το κλείσετε τώρα.", close: "Κλείσιμο" },
  Dutch:      { report: "Probleem melden", sub: "Vertel ons wat er misging: een verkeerd antwoord, een bug, wat dan ook.", placeholder: "Beschrijf het probleem...", send: "Melding versturen", sending: "Versturen...", error: "Verzenden mislukt. Probeer het opnieuw.", thanks: "Bedankt voor de melding.", thanksSub: "Je kunt dit nu sluiten.", close: "Sluiten" },
  Swedish:    { report: "Rapportera ett problem", sub: "Berätta vad som gick fel: ett felaktigt svar, en bugg, vad som helst.", placeholder: "Beskriv problemet...", send: "Skicka rapport", sending: "Skickar...", error: "Det gick inte att skicka. Försök igen.", thanks: "Tack för rapporten.", thanksSub: "Du kan stänga detta nu.", close: "Stäng" },
  Turkish:    { report: "Sorun bildir", sub: "Neyin yanlış gittiğini söyleyin: yanlış bir yanıt, bir hata, her şey.", placeholder: "Sorunu açıklayın...", send: "Bildirim gönder", sending: "Gönderiliyor...", error: "Gönderilemedi. Lütfen tekrar deneyin.", thanks: "Bildiriminiz için teşekkürler.", thanksSub: "Şimdi kapatabilirsiniz.", close: "Kapat" },
  Chinese:    { report: "报告问题", sub: "告诉我们出了什么问题：错误的回答、漏洞，任何问题都可以。", placeholder: "描述问题...", send: "提交报告", sending: "提交中...", error: "提交失败，请重试。", thanks: "感谢您的反馈。", thanksSub: "您现在可以关闭了。", close: "关闭" },
  Tagalog:    { report: "Mag-ulat ng problema", sub: "Sabihin sa amin kung ano ang nangyaring mali: maling sagot, bug, kahit ano.", placeholder: "Ilarawan ang problema...", send: "Ipadala ang ulat", sending: "Ipinapadala...", error: "Hindi naipadala. Pakisubukan muli.", thanks: "Salamat sa ulat.", thanksSub: "Maaari mo na itong isara.", close: "Isara" },
  Hindi:      { report: "समस्या की रिपोर्ट करें", sub: "हमें बताएं कि क्या गलत हुआ: गलत उत्तर, कोई बग, कुछ भी।", placeholder: "समस्या का वर्णन करें...", send: "रिपोर्ट भेजें", sending: "भेजा जा रहा है...", error: "भेजा नहीं जा सका। कृपया पुनः प्रयास करें।", thanks: "रिपोर्ट के लिए धन्यवाद।", thanksSub: "अब आप इसे बंद कर सकते हैं।", close: "बंद करें" },
  Tamil:      { report: "சிக்கலைப் புகாரளி", sub: "என்ன தவறு நடந்தது என்று சொல்லுங்கள்: தவறான பதில், பிழை, எதுவும்.", placeholder: "சிக்கலை விவரிக்கவும்...", send: "புகாரை அனுப்பு", sending: "அனுப்புகிறது...", error: "அனுப்ப முடியவில்லை. மீண்டும் முயற்சிக்கவும்.", thanks: "புகாருக்கு நன்றி.", thanksSub: "இப்போது மூடலாம்.", close: "மூடு" },
  Korean:     { report: "문제 신고", sub: "무엇이 잘못되었는지 알려주세요: 잘못된 답변, 버그, 무엇이든.", placeholder: "문제를 설명해 주세요...", send: "신고 보내기", sending: "전송 중...", error: "전송하지 못했습니다. 다시 시도해 주세요.", thanks: "신고해 주셔서 감사합니다.", thanksSub: "이제 닫으셔도 됩니다.", close: "닫기" },
  Japanese:   { report: "問題を報告", sub: "何が問題だったか教えてください：間違った回答、不具合、何でも。", placeholder: "問題を説明してください...", send: "報告を送信", sending: "送信中...", error: "送信できませんでした。もう一度お試しください。", thanks: "ご報告ありがとうございます。", thanksSub: "これで閉じても大丈夫です。", close: "閉じる" },
  Arabic:     { report: "الإبلاغ عن مشكلة", sub: "أخبرنا بما حدث خطأ: إجابة خاطئة، خلل، أي شيء.", placeholder: "صف المشكلة...", send: "إرسال البلاغ", sending: "جارٍ الإرسال...", error: "تعذّر الإرسال. حاول مرة أخرى.", thanks: "شكرًا على البلاغ.", thanksSub: "يمكنك الإغلاق الآن.", close: "إغلاق" },
};

export default function Home() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [transcript, setTranscript] = useState("");
  const [answer, setAnswer] = useState("");
  // speakSig is the server's signature over the answer; /speak only voices
  // text it signed, so it is sent back on every replay.
  const [messages, setMessages] = useState<{ question: string; answer: string; id: string; speakSig: string; rating?: 1 | -1 }[]>([]);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const [error, setError] = useState("");
  const [level, setLevel] = useState(0);
  const [mode, setMode] = useState<"voice" | "text">("voice");
  const [textInput, setTextInput] = useState("");
  const [isPaused, setIsPaused] = useState(false);              // is the audio paused?
  const [playingIdx, setPlayingIdx] = useState<number | null>(null); // which answer is playing

  const [autoDetect, setAutoDetect] = useState(true);
  const [selectedLang, setSelectedLang] = useState("English"); // used when auto is off
  const [detectedLang, setDetectedLang] = useState("English"); // set after a question, used when auto is on
  const [langOpen, setLangOpen] = useState(false);
  const [showTopics, setShowTopics] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [reportText, setReportText] = useState("");
  const [reportStatus, setReportStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [session, setSession] = useState(""); // bot-check session token
  const [verifyError, setVerifyError] = useState("");
  const langRef = useRef<HTMLDivElement | null>(null);
  const turnstileRef = useRef<HTMLDivElement | null>(null);

  // Persist the verify session so we don't re-challenge on every visit. The token
  // is "<exp>.<sig>" so we can check expiry locally before reusing it.
  function saveSession(s: string) {
    try { localStorage.setItem(SESSION_KEY, s); } catch { /* ignore */ }
    setSession(s);
  }
  // Called on any 401: drop the session so Turnstile runs again.
  function clearSession() {
    try { localStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
    setSession("");
  }
  useEffect(() => {
    const saved = readSavedSession();
    if (!saved) return;
    // Defer out of the effect body (avoids react-hooks/set-state-in-effect).
    const id = setTimeout(() => setSession(saved), 0);
    return () => clearTimeout(id);
  }, []);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordCapRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

  const busy = phase === "transcribing" || phase === "thinking" || phase === "speaking";
  // Active UI language is derived, not stored: when auto-detect is off the
  // user's selection drives it; when on, the last detected language does.
  const activeLang = autoDetect ? detectedLang : selectedLang;
  const t = UI[activeLang] || UI.English;
  const tt = TOPIC_TEXT[activeLang] || TOPIC_TEXT.English; // topics popup text
  const rt = REPORT_TEXT[activeLang] || REPORT_TEXT.English; // report modal text
  const rtl = RTL.has(activeLang);

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (recordCapRef.current) clearTimeout(recordCapRef.current);
      if (audioCtxRef.current) audioCtxRef.current.close();
    };
  }, []);

  // Bot check (Cloudflare Turnstile). Exchange a Turnstile token for a session
  // token the backend will accept on /ask, /transcribe, /speak, /report and
  // /feedback. If no site key is configured (local dev), /api/verify is asked
  // for a session without a token, which it only grants in development.
  async function verifyToken(token: string) {
    setVerifyError("");
    const failed = "Verification didn't go through. Please try again.";
    try {
      // Verify via the Vercel serverless route (/api/verify): it can reach
      // Cloudflare, unlike the HF Space. It returns a session the backend accepts.
      const r = await fetch(`/api/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (!r.ok) {
        // Details stay in the console; the visitor sees a generic message.
        console.error("verify failed", r.status);
        setVerifyError(failed);
        resetTurnstile();
        return;
      }
      const d = await r.json();
      if (typeof d.session === "string" && d.session) { saveSession(d.session); setVerifyError(""); }
      else { setVerifyError(failed); resetTurnstile(); }
    } catch (e) {
      console.error("verify error", e);
      setVerifyError(failed);
      resetTurnstile();
    }
  }

  function resetTurnstile() {
    const w = (window as unknown as { turnstile?: { reset?: (id?: string) => void } }).turnstile;
    try { w?.reset?.(); } catch { /* ignore */ }
  }

  useEffect(() => {
    if (session) return;
    if (!TURNSTILE_SITEKEY) {
      // Local dev without a site key: fetch a dev session (skipped while a
      // saved one is being restored).
      if (readSavedSession()) return;
      let cancelled = false;
      fetch(`/api/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "" }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (cancelled) return;
          if (d && typeof d.session === "string" && d.session) saveSession(d.session);
          else console.error("dev session unavailable: set TURNSTILE_SECRET/SITEKEY or run in development");
        })
        .catch((e) => console.error("dev session error", e));
      return () => { cancelled = true; };
    }
    const SCRIPT_ID = "cf-turnstile-script";
    function render() {
      const w = (window as unknown as { turnstile?: { render: (el: HTMLElement, opts: object) => void } }).turnstile;
      if (w && turnstileRef.current && !turnstileRef.current.hasChildNodes()) {
        w.render(turnstileRef.current, {
          sitekey: TURNSTILE_SITEKEY,
          callback: (token: string) => verifyToken(token),
        });
      }
    }
    if (!document.getElementById(SCRIPT_ID)) {
      const s = document.createElement("script");
      s.id = SCRIPT_ID;
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
      s.async = true;
      s.defer = true;
      s.onload = render;
      document.head.appendChild(s);
    } else {
      render();
    }
    // verifyToken only reads stable setters; re-running on its identity would
    // needlessly re-render the Turnstile widget.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  // Auto-grow the text box with its content (up to a max, then it scrolls),
  // instead of staying one line with an inner scrollbar.
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [textInput, mode]);

  // Auto-scroll the thread to the newest message as the conversation grows.
  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, transcript, phase]);

  useEffect(() => {
    if (!langOpen) return;
    function onClick(e: MouseEvent) {
      if (langRef.current && !langRef.current.contains(e.target as Node)) setLangOpen(false);
    }
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") setLangOpen(false); }
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [langOpen]);

  async function startRecording() {
    setError("");
    setAnswer("");
    setTranscript("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      audioCtxRef.current = ctx;
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        setLevel(Math.min(1, Math.sqrt(sum / data.length) * 3.2));
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();

      const recorder = new MediaRecorder(stream);
      let aborted = false;
      chunksRef.current = [];
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data); };
      recorder.onstop = () => {
        if (recordCapRef.current) { clearTimeout(recordCapRef.current); recordCapRef.current = null; }
        stream.getTracks().forEach((tr) => tr.stop());
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        setLevel(0);
        if (aborted) return; // recording was cancelled before it started; discard
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        handleAudio(blob);
      };
      mediaRecorderRef.current = recorder;

      // Start capturing immediately, while the UI still shows "get ready", so the
      // mic is already recording by the time the user is cued to speak. The short
      // warm-up beat is just ambient audio (trimmed by transcription) — this is
      // what stops the first words of the sentence from being clipped.
      setPhase("arming");
      recorder.start();
      await new Promise((r) => setTimeout(r, 550));
      if (mediaRecorderRef.current !== recorder) {
        aborted = true;
        try { recorder.stop(); } catch { /* already stopped */ }
        return;
      }
      setPhase("recording");
      // Cap the recording length (bounds the /transcribe upload). The timer
      // checks the ref and recorder.state, not the `phase` captured by this
      // closure, which would still read "arming" here.
      if (recordCapRef.current) clearTimeout(recordCapRef.current);
      recordCapRef.current = setTimeout(() => {
        recordCapRef.current = null;
        if (mediaRecorderRef.current === recorder && recorder.state === "recording") {
          recorder.stop();
          setPhase("transcribing");
        }
      }, RECORDING_MAX_MS);
    } catch {
      setError(t.micError);
      setPhase("idle");
    }
  }

  function stopRecording() {
    if (mediaRecorderRef.current && phase === "recording") {
      mediaRecorderRef.current.stop();
      setPhase("transcribing");
    }
  }

  function toggleRecording() {
    if (phase === "recording") stopRecording();
    else if (phase === "idle") startRecording();
  }

  async function handleAudio(blob: Blob) {
    try {
      const form = new FormData();
      form.append("audio", blob, "question.webm");
      if (!autoDetect) form.append("language", selectedLang);
      const tRes = await fetch(`${API_BASE}/transcribe`, { method: "POST", body: form, headers: { "X-Session": session } });
      if (tRes.status === 401) { clearSession(); throw new Error("expired"); }
      if (tRes.status === 429) { setError(t.slowDown); setPhase("idle"); return; }
      if (!tRes.ok) throw new Error("transcribe"); // includes 413 (too large)
      const tdata = await tRes.json();
      const question = (tdata.text || "").trim();
      setTranscript(question);
      if (!question) {
        setError(t.noCatch);
        setPhase("idle");
        return;
      }
      await askQuestion(question, true);
    } catch {
      setError(t.backendError);
      setPhase("idle");
    }
  }

  // Shared ask flow. speak=true also plays the spoken answer (voice mode);
  // speak=false just shows the text answer (text mode).
  async function askQuestion(question: string, speak: boolean) {
    try {
      setPhase("thinking");
      const messageId = newId();
      const dev = getDeviceInfo();
      // Only the question/answer text of the last 6 turns is sent as context,
      // cut to the backend's own caps so long multibyte answers cannot push the
      // request past its 128 KB body limit.
      const history = messages.slice(-6).map((m) => ({ question: m.question.slice(0, 2000), answer: m.answer.slice(0, 4000) }));
      const aRes = await fetch(`${API_BASE}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Session": session },
        body: JSON.stringify({ question, history, client_id: getClientId(), message_id: messageId, platform: dev.platform, browser: dev.browser, mode: speak ? "voice" : "text" }),
      });
      if (aRes.status === 401) {
        // Session expired: put the question (typed or transcribed) back in the
        // composer so it can be resent after Turnstile runs again.
        setTextInput((prev) => prev || question.slice(0, QUESTION_MAX));
        clearSession();
        throw new Error("expired");
      }
      if (aRes.status === 429) { setError(t.slowDown); setPhase("idle"); return; }
      if (!aRes.ok) throw new Error("ask"); // includes 413 (too large)
      const aData = await aRes.json();
      const replyText = typeof aData.answer === "string" ? aData.answer : "";
      const speakSig = typeof aData.speak_sig === "string" ? aData.speak_sig : "";
      // Commit the completed turn to the visible thread and clear the pending
      // question bubble.
      setMessages((prev) => [...prev, { question, answer: replyText, id: messageId, speakSig }]);
      setTranscript("");
      setAnswer(replyText); // latest answer (drives the New-chat bar visibility)
      if (autoDetect && aData.language) {
        setDetectedLang(normalizeLang(aData.language));
      }

      // Auto-play aloud ONLY for voice-mode turns (speak=true). Text-mode turns
      // stay silent by default; the user taps that turn's own replay to hear it.
      if (!speak) {
        setPhase("idle");
        return;
      }
      await playText(replyText, speakSig, messages.length); // index of the just-added turn
    } catch {
      setError(t.backendError);
      setPhase("idle");
    }
  }

  // Synthesize and play a specific message's text. Used by voice-mode auto-play
  // AND by every per-message replay button. It always re-fetches /speak for the
  // exact text passed in, so each replay plays ITS OWN message — the old design
  // shared one <audio> element and replayed whatever clip was last loaded.
  // `sig` is the speak_sig /ask returned for this exact text; without a valid
  // one the backend answers 403 and the voiceUnavailable message is shown.
  async function playText(text: string, sig: string, idx: number) {
    if (!text) return;
    try {
      setPlayingIdx(idx);
      setIsPaused(false);
      setPhase("speaking");
      const sRes = await fetch(`${API_BASE}/speak`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Session": session },
        body: JSON.stringify({ text, sig }),
      });
      if (sRes.status === 401) clearSession();
      if (sRes.status === 429) { setError(t.slowDown); setPhase("idle"); setPlayingIdx(null); return; }
      const ttsType = sRes.headers.get("content-type") || "";
      if (!sRes.ok || !ttsType.includes("audio")) {
        setError(t.voiceUnavailable);
        setPhase("idle");
        setPlayingIdx(null);
        return;
      }
      const audioBlob = await sRes.blob();
      const url = URL.createObjectURL(audioBlob);
      if (audioRef.current) {
        audioRef.current.src = url;
        audioRef.current.onended = () => { setPhase("idle"); setPlayingIdx(null); setIsPaused(false); URL.revokeObjectURL(url); };
        audioRef.current.onerror = () => { setError(t.voiceUnavailable); setPhase("idle"); setPlayingIdx(null); URL.revokeObjectURL(url); };
        await audioRef.current.play();
      } else {
        setPhase("idle");
        setPlayingIdx(null);
      }
    } catch {
      setError(t.voiceUnavailable);
      setPhase("idle");
      setPlayingIdx(null);
    }
  }

  // Pause/resume the current playback.
  function togglePause() {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) { a.play(); setIsPaused(false); }
    else { a.pause(); setIsPaused(true); }
  }

  // Stop playback entirely and clear the controls.
  function stopAudio() {
    const a = audioRef.current;
    if (a) { a.pause(); a.currentTime = 0; }
    setIsPaused(false);
    setPlayingIdx(null);
    setPhase("idle");
  }

  function submitText() {
    const q = textInput.trim();
    if (!q || busy || phase === "arming") return;
    setError("");
    setTranscript(q);
    setAnswer("");
    setTextInput("");
    askQuestion(q, false);
  }

  function newChat() {
    if (busy || phase === "arming" || phase === "recording") return;
    if (audioRef.current) audioRef.current.pause();
    setMessages([]);
    setTranscript("");
    setAnswer("");
    setError("");
    setTextInput("");
    setPlayingIdx(null);
    setIsPaused(false);
  }

  function openReport() {
    setReportText("");
    setReportStatus("idle");
    setShowReport(true);
  }

  async function submitReport() {
    const description = reportText.trim().slice(0, REPORT_MAX);
    if (!description || reportStatus === "sending") return;
    setReportStatus("sending");
    const dev = getDeviceInfo();
    try {
      const r = await fetch(`${API_BASE}/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Session": session },
        body: JSON.stringify({ description, client_id: getClientId(), mode, platform: dev.platform, browser: dev.browser }),
      });
      if (r.status === 401) {
        // Session expired: re-run the bot check; the text stays so they can resend.
        clearSession();
        setReportStatus("error");
        return;
      }
      const d = await r.json().catch(() => ({}));
      setReportStatus(r.ok && d.ok !== false ? "sent" : "error");
    } catch {
      setReportStatus("error");
    }
  }

  // Thumbs up/down on a specific answer. Clicking the same one again removes the
  // vote. Optimistically marks the choice, then records it against that turn's
  // message id in Supabase.
  async function sendFeedback(idx: number, rating: 1 | -1) {
    const m = messages[idx];
    if (!m || !m.id) return;
    const next: 0 | 1 | -1 = m.rating === rating ? 0 : rating; // second click clears
    setMessages((prev) =>
      prev.map((row, i) =>
        i === idx ? { ...row, rating: next === 0 ? undefined : next } : row
      )
    );
    try {
      const r = await fetch(`${API_BASE}/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Session": session },
        body: JSON.stringify({ message_id: m.id, rating: next, client_id: getClientId() }),
      });
      if (r.status === 401) clearSession();
    } catch {
      /* best-effort; the choice still shows selected */
    }
  }

  const statusLabel: Record<Phase, string> = {
    idle: t.tapToAsk,
    arming: t.getReady,
    recording: t.speakNow,
    transcribing: t.reading,
    thinking: t.thinking,
    speaking: t.speaking,
  };

  function askTopic(q: string) {
    setMode("text");
    setTextInput(q);
    setShowTopics(false);
  }

  useEffect(() => {
    if (!showTopics) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setShowTopics(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showTopics]);

  const micScale = phase === "recording" ? 1 + level * 0.12 : 1;

  return (
    <main className="page" dir={rtl ? "rtl" : "ltr"}>
      <div className="aurora" aria-hidden="true" />

      {TURNSTILE_SITEKEY && !session && (
        <div className="verify-overlay">
          <div className="verify-card">
            <p className="verify-title">Just checking you&apos;re human</p>
            <p className="verify-sub">This keeps the assistant available for everyone.</p>
            <div ref={turnstileRef} className="verify-widget" />
            {verifyError && (
              <p style={{ color: "#e5534b", fontSize: 13, lineHeight: 1.5, marginTop: 12, maxWidth: 320 }}>{verifyError}</p>
            )}
          </div>
        </div>
      )}

      <ThemeToggle />

      <Link href="/" className="home-link">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <line x1="19" y1="12" x2="5" y2="12" /><polyline points="12 19 5 12 12 5" />
        </svg>
        {t.home}
      </Link>

      <header className="masthead">
        <span className="eyebrow">{t.eyebrow}</span>
        <h1>
          {t.title1}{t.titleAccent}
        </h1>
      </header>

      <div className="controls" ref={langRef}>
        <button
          type="button"
          className={`toggle ${autoDetect ? "on" : ""}`}
          onClick={() => phase === "idle" && setAutoDetect((v) => !v)}
          disabled={phase !== "idle"}
          role="switch"
          aria-checked={autoDetect}
        >
          <span className="toggle-track"><span className="toggle-thumb" /></span>
          <span className="toggle-label">{t.autoLabel}</span>
        </button>

        {!autoDetect && (
          <div className="lang-pick">
            <span className="lang-caption">{mode === "text" ? t.writeIn : t.speakIn}</span>
            <button
              type="button"
              className={`lang-trigger ${langOpen ? "open" : ""}`}
              onClick={() => phase === "idle" && setLangOpen((o) => !o)}
              disabled={phase !== "idle"}
              aria-haspopup="listbox"
              aria-expanded={langOpen}
            >
              <span className="lang-current">
                {LANGUAGES.find((l) => l.name === selectedLang)?.native || selectedLang}
              </span>
              <span className="lang-chevron" aria-hidden="true">▾</span>
            </button>
            {langOpen && (
              <ul className="lang-menu" role="listbox">
                {LANGUAGES.map((l) => (
                  <li key={l.name} role="option" aria-selected={l.name === selectedLang}>
                    <button
                      type="button"
                      className={`lang-option ${l.name === selectedLang ? "selected" : ""}`}
                      onClick={() => { setSelectedLang(l.name); setLangOpen(false); }}
                    >
                      <span className="lang-native">{l.native}</span>
                      <span className="lang-english">{l.name}</span>
                      {l.name === selectedLang && <span className="lang-check" aria-hidden="true">✓</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <button type="button" className="topics-trigger" onClick={() => setShowTopics(true)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
        {tt.trigger}
      </button>

      <div className="mode-tabs" role="tablist" aria-label="Input mode">
        <button
          role="tab"
          aria-selected={mode === "voice"}
          className={`mode-tab ${mode === "voice" ? "active" : ""}`}
          onClick={() => mode !== "voice" && !busy && phase === "idle" && setMode("voice")}
          disabled={busy || phase === "arming" || phase === "recording"}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="2" width="6" height="11" rx="3" /><path d="M5 10v1a7 7 0 0 0 14 0v-1" /><line x1="12" y1="18" x2="12" y2="22" />
          </svg>
          {t.voiceTab}
        </button>
        <button
          role="tab"
          aria-selected={mode === "text"}
          className={`mode-tab ${mode === "text" ? "active" : ""}`}
          onClick={() => mode !== "text" && !busy && phase === "idle" && setMode("text")}
          disabled={busy || phase === "arming" || phase === "recording"}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 7h16M4 12h16M4 17h10" />
          </svg>
          {t.textTab}
        </button>
      </div>

      {mode === "voice" ? (
        <section className="stage" aria-live="polite">
          <div className="mic-wrap" style={{ transform: `scale(${micScale})` }}>
            <button
              className={`mic mic--${phase}`}
              onClick={toggleRecording}
              disabled={busy || phase === "arming"}
              aria-label={phase === "recording" ? "Stop and send" : "Start speaking"}
            >
              <span className="ring ring1" />
              <span className="ring ring2" />
              <span className="ring ring3" />
              <span className="orb" />
              {phase === "arming" ? (
                <span className="ready-pulse" aria-hidden="true" />
              ) : phase === "recording" ? (
                <WaveGlyph level={level} />
              ) : (
                <MicGlyph spinning={phase === "transcribing" || phase === "thinking" || phase === "speaking"} />
              )}
            </button>
          </div>
          <p className={`status ${phase === "arming" ? "armed" : ""} ${phase === "recording" ? "live" : ""}`}>
            {statusLabel[phase]}
            {busy && <span className="dots"><i>.</i><i>.</i><i>.</i></span>}
          </p>
        </section>
      ) : (
        <section className="textbox-area">
          <div className="textbox">
            <textarea
              ref={composerRef}
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submitText();
                }
              }}
              placeholder={t.typePlaceholder}
              rows={1}
              maxLength={QUESTION_MAX}
              disabled={busy}
              dir={rtl ? "rtl" : "ltr"}
            />
            <button
              className="send-btn"
              onClick={submitText}
              disabled={busy || !textInput.trim()}
              aria-label={t.send}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3.5 5 L20.5 12 L3.5 19 L8 12 Z" />
              </svg>
            </button>
          </div>
          {textInput.length >= QUESTION_HINT_AT && (
            <p
              className={`composer-count${textInput.length >= QUESTION_MAX ? " composer-count--max" : ""}`}
              aria-live="polite"
            >
              {textInput.length} / {QUESTION_MAX}
            </p>
          )}
        </section>
      )}

      {(messages.length > 0 || transcript || answer) && (
        <div className="newchat-bar">
          <button
            className="newchat-btn"
            onClick={newChat}
            disabled={busy || phase === "arming" || phase === "recording"}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" />
            </svg>
            {t.newChat}
          </button>
        </div>
      )}

      <section className="thread">
        {messages.map((m, i) => (
          <div key={i} className="turn">
            <div className="bubble bubble--you">
              <span className="who">{t.youAsked}</span>
              <p>{m.question}</p>
            </div>
            <div className="bubble bubble--eagle">
              <span className="who">
                {t.eagle}
                <button
                  className="replay"
                  onClick={() => playText(m.answer, m.speakSig, i)}
                  disabled={busy || phase === "arming" || phase === "recording"}
                >▸ {t.replay}</button>
                {playingIdx === i && phase === "speaking" && (
                  <>
                    <button
                      className="replay"
                      onClick={togglePause}
                      aria-label={isPaused ? "Resume" : "Pause"}
                    >{isPaused ? "▶" : "❚❚"}</button>
                    <button
                      className="replay"
                      onClick={stopAudio}
                      aria-label="Stop"
                    >■</button>
                  </>
                )}
              </span>
              <p>{m.answer}</p>
              <div className="feedback-row">
                <button
                  className={`feedback-btn${m.rating === 1 ? " feedback-btn--on" : ""}`}
                  onClick={() => sendFeedback(i, 1)}
                  aria-label="Helpful"
                  aria-pressed={m.rating === 1}
                  title="Helpful"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill={m.rating === 1 ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" />
                  </svg>
                </button>
                <button
                  className={`feedback-btn${m.rating === -1 ? " feedback-btn--on feedback-btn--down" : ""}`}
                  onClick={() => sendFeedback(i, -1)}
                  aria-label="Not helpful"
                  aria-pressed={m.rating === -1}
                  title="Not helpful"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill={m.rating === -1 ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17" />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        ))}
        {transcript && (
          <div className="bubble bubble--you">
            <span className="who">{t.youAsked}</span>
            <p>{transcript}</p>
          </div>
        )}
        {phase === "thinking" && (
          <div className="bubble bubble--eagle bubble--thinking" aria-live="polite" aria-label={t.thinking}>
            <span className="who">{t.eagle}</span>
            <span className="typing" aria-hidden="true"><i /><i /><i /></span>
          </div>
        )}
        {error && (
          <div className="bubble bubble--error" style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }}>
              <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
            <p style={{ margin: 0 }}>{error}</p>
          </div>
        )}
        <div ref={threadEndRef} />
      </section>

      <audio ref={audioRef} hidden />
      <footer className="foot">
        <button type="button" className="report-btn" onClick={openReport}>{rt.report}</button>
        <span className="foot-note">Not an official Florida Gulf Coast University website</span>
      </footer>

      {showReport && (
        <div className="report-overlay" onClick={() => setShowReport(false)}>
          <div
            className="report-modal"
            role="dialog"
            aria-modal="true"
            aria-label={rt.report}
            onClick={(e) => e.stopPropagation()}
          >
            <button className="report-close" onClick={() => setShowReport(false)} aria-label={rt.close}>×</button>
            {reportStatus === "sent" ? (
              <div className="report-done">
                <p className="report-title">{rt.thanks}</p>
                <p className="report-sub">{rt.thanksSub}</p>
                <button className="report-submit" onClick={() => setShowReport(false)}>{rt.close}</button>
              </div>
            ) : (
              <>
                <p className="report-title">{rt.report}</p>
                <p className="report-sub">{rt.sub}</p>
                <textarea
                  className="report-textarea"
                  value={reportText}
                  onChange={(e) => setReportText(e.target.value)}
                  placeholder={rt.placeholder}
                  rows={5}
                  maxLength={REPORT_MAX}
                  autoFocus
                />
                {reportStatus === "error" && (
                  <p className="report-error">{rt.error}</p>
                )}
                <button
                  className="report-submit"
                  onClick={submitReport}
                  disabled={!reportText.trim() || reportStatus === "sending"}
                >
                  {reportStatus === "sending" ? rt.sending : rt.send}
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {showTopics && (
        <div className="topics-overlay" onClick={() => setShowTopics(false)}>
          <div
            className="topics-modal"
            role="dialog"
            aria-modal="true"
            aria-label="What you can ask"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="topics-head">
              <h2>{tt.title}</h2>
              <button type="button" className="topics-close" onClick={() => setShowTopics(false)} aria-label="Close">&#10005;</button>
            </div>
            <p className="topics-sub">{tt.sub}</p>
            <div className="topics-grid">
              {tt.items.map((tp, i) => (
                <button type="button" key={i} className="topic-card" onClick={() => askTopic(tp.example)}>
                  <span className="topic-icon">{TOPIC_ICONS[i]}</span>
                  <span className="topic-title">{tp.title}</span>
                  <span className="topic-blurb">{tp.blurb}</span>
                  <span className="topic-ex">&ldquo;{tp.example}&rdquo;</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

    </main>
  );
}

function MicGlyph({ spinning }: { spinning: boolean }) {
  return (
    <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ position: "relative", animation: spinning ? "spin 1.4s linear infinite" : "none" }}>
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <line x1="12" y1="18" x2="12" y2="22" />
    </svg>
  );
}

function WaveGlyph({ level }: { level: number }) {
  const bars = [0.5, 0.85, 1, 0.7, 0.45];
  return (
    <div aria-hidden="true" style={{ position: "relative", display: "flex", alignItems: "center", gap: 4, height: 44 }}>
      {bars.map((b, i) => (
        <span key={i} style={{ width: 5, borderRadius: 4, background: "#fff", height: `${Math.max(8, b * (16 + level * 60))}px`, transition: "height 0.08s linear", animation: `eq 0.9s ${i * 0.08}s ease-in-out infinite` }} />
      ))}
    </div>
  );
}