import{Sa as w,i as h,y as i}from"./chunk-QJXEBUYJ.js";var p=class o{deferredPrompt=null;isMobile=i(!1);isIos=i(!1);isAndroid=i(!1);isTablet=i(!1);isLinux=i(!1);isInAppBrowser=i(!1);isStandalone=i(!1);isInstalled=i(!1);canPromptInstall=i(!1);isInstallModalOpen=i(!1);activeInstallTab=i("linux");shouldShowInstallButton=w(()=>!this.isStandalone());constructor(){this.initPlatformDetection(),this.initInstallPromptListener()}initPlatformDetection(){if(typeof window>"u")return;let e=navigator.userAgent||"",r=navigator.platform||"",s=/iPhone|iPad|iPod/i.test(e)||r==="MacIntel"&&navigator.maxTouchPoints>1;this.isIos.set(s);let l=/Android/i.test(e);this.isAndroid.set(l);let g=/Telegram|VKApp|Instagram|FBAN|FBAV|Line|WeChat/i.test(e);this.isInAppBrowser.set(g);let n=typeof window<"u"?window.innerWidth:1024,x=typeof window<"u"?window.innerHeight:768,d=Math.min(n,x),y=/iPad/i.test(e)||r==="MacIntel"&&navigator.maxTouchPoints>1&&n>=768||l&&!/Mobile/i.test(e)||d>=600&&d<=1024;this.isTablet.set(y);let f=s||l||/webOS|BlackBerry|IEMobile|Opera Mini/i.test(e);this.isMobile.set(f);let m=!f&&/Linux/i.test(e||r);this.isLinux.set(m);let k=/RecroApp/i.test(e)||typeof window<"u"&&(typeof window.AndroidMediaBridge<"u"||typeof window.recroMediaAction<"u"),c=typeof window<"u"&&window.matchMedia("(display-mode: standalone)").matches||typeof navigator<"u"&&navigator.standalone===!0||k;this.isStandalone.set(c),c&&this.isInstalled.set(!0);try{window.matchMedia("(display-mode: standalone)").addEventListener("change",a=>{this.isStandalone.set(a.matches),a.matches&&(this.isInstalled.set(!0),this.canPromptInstall.set(!1),this.deferredPrompt=null)})}catch{}window.addEventListener("resize",()=>{let a=navigator.userAgent||"",u=/iPhone|iPad|iPod/i.test(a)||/Android|webOS|BlackBerry|IEMobile|Opera Mini/i.test(a)||navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1;this.isMobile.set(u)})}initInstallPromptListener(){if(typeof window>"u")return;let e=window.__pwaDeferredPrompt;e&&(this.deferredPrompt=e,this.canPromptInstall.set(!0)),window.addEventListener("pwa-prompt-available",s=>{this.deferredPrompt=s.detail||window.__pwaDeferredPrompt,this.canPromptInstall.set(!0)}),window.addEventListener("beforeinstallprompt",s=>{s.preventDefault(),this.deferredPrompt=s,window.__pwaDeferredPrompt=s,this.canPromptInstall.set(!0)});let r=()=>{this.deferredPrompt=null,window.__pwaDeferredPrompt=null,this.canPromptInstall.set(!1),this.isInstalled.set(!0),this.isInstallModalOpen.set(!1);try{localStorage.setItem("recro_pwa_installed","true"),localStorage.setItem("recro_installed","true")}catch{}};window.addEventListener("appinstalled",r),window.addEventListener("pwa-installed",r)}async promptInstall(){if(this.isStandalone()||this.isInstalled())return"already-installed";if(this.deferredPrompt)try{let e=this.deferredPrompt;this.deferredPrompt=null,window.__pwaDeferredPrompt=null,this.canPromptInstall.set(!1),await e.prompt();let r=await e.userChoice;return r&&r.outcome==="accepted"?(this.isInstalled.set(!0),this.closeInstallModal(),"accepted"):(this.openInstallModal(),"dismissed")}catch(e){console.warn("[PWA] Prompt call failed, falling back to manual instructions:",e)}return this.openInstallModal(),"manual"}openInstallModal(e){e?this.activeInstallTab.set(e):this.isIos()?this.activeInstallTab.set("ios"):this.isAndroid()||/Android/i.test(navigator.userAgent||"")?this.activeInstallTab.set("android"):/Mac/i.test(navigator.platform||navigator.userAgent||"")?this.activeInstallTab.set("macos"):/Win/i.test(navigator.platform||navigator.userAgent||"")?this.activeInstallTab.set("windows"):this.activeInstallTab.set("linux"),this.isInstallModalOpen.set(!0)}closeInstallModal(){this.isInstallModalOpen.set(!1)}static \u0275fac=function(r){return new(r||o)};static \u0275prov=h({token:o,factory:o.\u0275fac,providedIn:"root"})};function t(o){return`data:image/svg+xml;utf8,${encodeURIComponent(o.trim())}`}var M=[{id:"studio-headphones",name:"\u041D\u0430\u0443\u0448\u043D\u0438\u043A\u0438",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
        <defs>
          <linearGradient id="bg_sh" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#18181b"/>
            <stop offset="100%" stop-color="#09090b"/>
          </linearGradient>
        </defs>
        <rect width="128" height="128" rx="64" fill="url(#bg_sh)"/>
        <path d="M36 68 C36 46, 46 34, 64 34 C82 34, 92 46, 92 68" fill="none" stroke="#e4e4e7" stroke-width="5" stroke-linecap="round"/>
        <rect x="28" y="60" width="14" height="26" rx="7" fill="#27272a" stroke="#a1a1aa" stroke-width="2"/>
        <rect x="86" y="60" width="14" height="26" rx="7" fill="#27272a" stroke="#a1a1aa" stroke-width="2"/>
        <line x1="56" y1="73" x2="56" y2="81" stroke="#ffffff" stroke-width="3" stroke-linecap="round"/>
        <line x1="64" y1="68" x2="64" y2="86" stroke="#ffffff" stroke-width="3" stroke-linecap="round"/>
        <line x1="72" y1="73" x2="72" y2="81" stroke="#ffffff" stroke-width="3" stroke-linecap="round"/>
      </svg>
    `)},{id:"vinyl-groove",name:"\u0412\u0438\u043D\u0438\u043B",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
        <defs>
          <linearGradient id="bg_vg" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#141416"/>
            <stop offset="100%" stop-color="#09090b"/>
          </linearGradient>
        </defs>
        <rect width="128" height="128" rx="64" fill="url(#bg_vg)"/>
        <circle cx="64" cy="64" r="48" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="2"/>
        <circle cx="64" cy="64" r="38" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1.5"/>
        <circle cx="64" cy="64" r="28" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="2"/>
        <circle cx="64" cy="64" r="18" fill="#27272a" stroke="#71717a" stroke-width="1.5"/>
        <circle cx="64" cy="64" r="5" fill="#09090b" stroke="#ffffff" stroke-width="1.5"/>
        <path d="M42 36 A48 48 0 0 1 86 36" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="3.5" stroke-linecap="round"/>
      </svg>
    `)},{id:"soundwave-dark",name:"\u0421\u0438\u0433\u043D\u0430\u043B",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
        <defs>
          <linearGradient id="bg_sw" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#1e1b4b"/>
            <stop offset="100%" stop-color="#09090b"/>
          </linearGradient>
        </defs>
        <rect width="128" height="128" rx="64" fill="url(#bg_sw)"/>
        <line x1="32" y1="64" x2="32" y2="64" stroke="#818cf8" stroke-width="4" stroke-linecap="round"/>
        <line x1="40" y1="56" x2="40" y2="72" stroke="#818cf8" stroke-width="4" stroke-linecap="round"/>
        <line x1="48" y1="46" x2="48" y2="82" stroke="#a5b4fc" stroke-width="4" stroke-linecap="round"/>
        <line x1="56" y1="38" x2="56" y2="90" stroke="#ffffff" stroke-width="4" stroke-linecap="round"/>
        <line x1="64" y1="32" x2="64" y2="96" stroke="#ffffff" stroke-width="4" stroke-linecap="round"/>
        <line x1="72" y1="38" x2="72" y2="90" stroke="#ffffff" stroke-width="4" stroke-linecap="round"/>
        <line x1="80" y1="46" x2="80" y2="82" stroke="#a5b4fc" stroke-width="4" stroke-linecap="round"/>
        <line x1="88" y1="56" x2="88" y2="72" stroke="#818cf8" stroke-width="4" stroke-linecap="round"/>
        <line x1="96" y1="64" x2="96" y2="64" stroke="#818cf8" stroke-width="4" stroke-linecap="round"/>
      </svg>
    `)},{id:"studio-microphone",name:"\u041C\u0438\u043A\u0440\u043E\u0444\u043E\u043D",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
        <defs>
          <linearGradient id="bg_sm" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#18181b"/>
            <stop offset="100%" stop-color="#09090b"/>
          </linearGradient>
        </defs>
        <rect width="128" height="128" rx="64" fill="url(#bg_sm)"/>
        <rect x="52" y="32" width="24" height="40" rx="12" fill="#27272a" stroke="#d4d4d8" stroke-width="2"/>
        <line x1="56" y1="44" x2="72" y2="44" stroke="#71717a" stroke-width="1.8"/>
        <line x1="56" y1="52" x2="72" y2="52" stroke="#71717a" stroke-width="1.8"/>
        <path d="M44 58 C44 76, 84 76, 84 58" fill="none" stroke="#d4d4d8" stroke-width="4" stroke-linecap="round"/>
        <line x1="64" y1="76" x2="64" y2="92" stroke="#d4d4d8" stroke-width="4" stroke-linecap="round"/>
        <line x1="50" y1="92" x2="78" y2="92" stroke="#d4d4d8" stroke-width="4" stroke-linecap="round"/>
      </svg>
    `)},{id:"synthesizer-keys",name:"\u0421\u0438\u043D\u0442\u0435\u0437\u0430\u0442\u043E\u0440",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
        <defs>
          <linearGradient id="bg_sk" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#1f2937"/>
            <stop offset="100%" stop-color="#0f172a"/>
          </linearGradient>
        </defs>
        <rect width="128" height="128" rx="64" fill="url(#bg_sk)"/>
        <g transform="translate(24, 38)">
          <rect x="0" y="0" width="80" height="52" rx="8" fill="#f4f4f5"/>
          <line x1="16" y1="0" x2="16" y2="52" stroke="#cbd5e1" stroke-width="1.5"/>
          <line x1="32" y1="0" x2="32" y2="52" stroke="#cbd5e1" stroke-width="1.5"/>
          <line x1="48" y1="0" x2="48" y2="52" stroke="#cbd5e1" stroke-width="1.5"/>
          <line x1="64" y1="0" x2="64" y2="52" stroke="#cbd5e1" stroke-width="1.5"/>
          <rect x="11" y="0" width="10" height="32" rx="2" fill="#18181b"/>
          <rect x="27" y="0" width="10" height="32" rx="2" fill="#18181b"/>
          <rect x="43" y="0" width="10" height="32" rx="2" fill="#18181b"/>
          <rect x="59" y="0" width="10" height="32" rx="2" fill="#18181b"/>
        </g>
      </svg>
    `)},{id:"audio-cassette",name:"\u041A\u0430\u0441\u0441\u0435\u0442\u0430",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
        <defs>
          <linearGradient id="bg_ac" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#2e1065"/>
            <stop offset="100%" stop-color="#09090b"/>
          </linearGradient>
        </defs>
        <rect width="128" height="128" rx="64" fill="url(#bg_ac)"/>
        <rect x="28" y="44" width="72" height="42" rx="6" fill="#18181b" stroke="#71717a" stroke-width="2"/>
        <rect x="38" y="52" width="52" height="24" rx="4" fill="#27272a"/>
        <circle cx="50" cy="64" r="6" fill="#09090b" stroke="#a1a1aa" stroke-width="1.5"/>
        <circle cx="78" cy="64" r="6" fill="#09090b" stroke="#a1a1aa" stroke-width="1.5"/>
        <rect x="60" y="61" width="8" height="6" fill="#ffffff"/>
      </svg>
    `)},{id:"equalizer-mixer",name:"\u041C\u0438\u043A\u0448\u0435\u0440",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
        <defs>
          <linearGradient id="bg_em" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#064e3b"/>
            <stop offset="100%" stop-color="#022c22"/>
          </linearGradient>
        </defs>
        <rect width="128" height="128" rx="64" fill="url(#bg_em)"/>
        <line x1="42" y1="36" x2="42" y2="92" stroke="#27272a" stroke-width="4" stroke-linecap="round"/>
        <line x1="64" y1="36" x2="64" y2="92" stroke="#27272a" stroke-width="4" stroke-linecap="round"/>
        <line x1="86" y1="36" x2="86" y2="92" stroke="#27272a" stroke-width="4" stroke-linecap="round"/>
        <rect x="36" y="52" width="12" height="16" rx="3" fill="#ffffff" stroke="#10b981" stroke-width="1.5"/>
        <rect x="58" y="42" width="12" height="16" rx="3" fill="#ffffff" stroke="#10b981" stroke-width="1.5"/>
        <rect x="80" y="68" width="12" height="16" rx="3" fill="#ffffff" stroke="#10b981" stroke-width="1.5"/>
      </svg>
    `)},{id:"studio-speaker",name:"\u041C\u043E\u043D\u0438\u0442\u043E\u0440",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
        <defs>
          <linearGradient id="bg_sp" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#27272a"/>
            <stop offset="100%" stop-color="#18181b"/>
          </linearGradient>
        </defs>
        <rect width="128" height="128" rx="64" fill="url(#bg_sp)"/>
        <rect x="38" y="30" width="52" height="68" rx="8" fill="#18181b" stroke="#71717a" stroke-width="2"/>
        <circle cx="64" cy="46" r="8" fill="#09090b" stroke="#a1a1aa" stroke-width="1.5"/>
        <circle cx="64" cy="74" r="16" fill="#09090b" stroke="#a1a1aa" stroke-width="2"/>
        <circle cx="64" cy="74" r="6" fill="#27272a"/>
      </svg>
    `)}],_=[{id:"obsidian-noir",name:"\u041E\u0431\u0441\u0438\u0434\u0438\u0430\u043D",gradient:"linear-gradient(135deg, #1f1f23 0%, #141416 50%, #09090b 100%)"},{id:"midnight-violet",name:"\u041F\u043E\u043B\u0443\u043D\u043E\u0447\u043D\u044B\u0439 \u0438\u043D\u0434\u0438\u0433\u043E",gradient:"linear-gradient(135deg, #2e1065 0%, #170938 50%, #09090b 100%)"},{id:"deep-slate",name:"\u0413\u0440\u0430\u0444\u0438\u0442",gradient:"linear-gradient(135deg, #334155 0%, #1e293b 50%, #09090b 100%)"},{id:"navy-noir",name:"\u0413\u043B\u0443\u0431\u043E\u043A\u0438\u0439 \u0441\u0438\u043D\u0438\u0439",gradient:"linear-gradient(135deg, #0f172a 0%, #020617 60%, #09090b 100%)"},{id:"emerald-noir",name:"\u0418\u0437\u0443\u043C\u0440\u0443\u0434\u043D\u044B\u0439 \u043D\u0443\u0430\u0440",gradient:"linear-gradient(135deg, #064e3b 0%, #022c22 60%, #09090b 100%)"},{id:"burgundy-noir",name:"\u0422\u0435\u043C\u043D\u044B\u0439 \u0431\u043E\u0440\u0434\u043E",gradient:"linear-gradient(135deg, #450a0a 0%, #1c0404 60%, #09090b 100%)"},{id:"platinum-noir",name:"\u041F\u043B\u0430\u0442\u0438\u043D\u0430",gradient:"linear-gradient(135deg, #52525b 0%, #27272a 60%, #09090b 100%)"},{id:"carbon-steel",name:"\u041A\u0430\u0440\u0431\u043E\u043D",gradient:"linear-gradient(135deg, #27272a 0%, #18181b 50%, #09090b 100%)"}],A=[{id:"default",name:"\u041E\u0431\u044B\u0447\u043D\u044B\u0439",color:"#71717a",cssClass:"avatar-frame-default"},{id:"white-clean",name:"\u0411\u0435\u043B\u044B\u0439 \u043C\u043E\u043D\u043E\u0445\u0440\u043E\u043C",color:"#ffffff",cssClass:"avatar-frame-white-clean"},{id:"cyber-cyan",name:"\u0411\u0438\u0440\u044E\u0437\u043E\u0432\u044B\u0439",color:"#06b6d4",cssClass:"avatar-frame-cyber-cyan"},{id:"emerald-pulse",name:"\u0418\u0437\u0443\u043C\u0440\u0443\u0434\u043D\u044B\u0439",color:"#10b981",cssClass:"avatar-frame-emerald-pulse"},{id:"silver-clean",name:"\u0421\u0435\u0440\u0435\u0431\u0440\u0438\u0441\u0442\u044B\u0439",color:"#e4e4e7",cssClass:"avatar-frame-silver-clean"},{id:"gold-vip",name:"\u0411\u0440\u043E\u043D\u0437\u0430",color:"#d97706",cssClass:"avatar-frame-gold-vip"}],B=["\u0412 \u043D\u0430\u0443\u0448\u043D\u0438\u043A\u0430\u0445","\u0412 \u043F\u043E\u0438\u0441\u043A\u0435 \u0437\u0432\u0443\u043A\u0430","\u0422\u043E\u043B\u044C\u043A\u043E \u043D\u043E\u0432\u044B\u0439 \u043C\u0430\u0442\u0435\u0440\u0438\u0430\u043B","\u041D\u043E\u0447\u043D\u043E\u0439 \u0440\u0435\u0436\u0438\u043C","\u041C\u0430\u043A\u0441\u0438\u043C\u0430\u043B\u044C\u043D\u0430\u044F \u0433\u0440\u043E\u043C\u043A\u043E\u0441\u0442\u044C","\u0420\u0430\u0431\u043E\u0442\u0430 \u0441\u043E \u0437\u0432\u0443\u043A\u043E\u043C","\u0421\u043B\u0443\u0448\u0430\u044E \u043F\u043B\u0435\u0439\u043B\u0438\u0441\u0442","\u0424\u043E\u043A\u0443\u0441"],G=[{id:"pl-minimal-white",name:"\u041C\u0438\u043D\u0438\u043C\u0430\u043B",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400">
        <defs>
          <linearGradient id="pl_g1" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#18181b"/>
            <stop offset="50%" stop-color="#0f0f12"/>
            <stop offset="100%" stop-color="#050507"/>
          </linearGradient>
        </defs>
        <rect width="400" height="400" fill="url(#pl_g1)"/>
        <circle cx="200" cy="180" r="100" fill="none" stroke="#ffffff" stroke-width="2.5" opacity="0.25"/>
        <circle cx="200" cy="180" r="70" fill="none" stroke="#ffffff" stroke-width="2" opacity="0.6"/>
        <polygon points="185,150 230,180 185,210" fill="#ffffff"/>
        <line x1="120" y1="310" x2="280" y2="310" stroke="#ffffff" stroke-width="2" stroke-linecap="round" opacity="0.8"/>
        <line x1="150" y1="322" x2="250" y2="322" stroke="#71717a" stroke-width="2" stroke-linecap="round"/>
      </svg>
    `)},{id:"pl-vinyl-record",name:"\u0412\u0438\u043D\u0438\u043B",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400">
        <defs>
          <linearGradient id="pl_v1" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#18181b"/>
            <stop offset="100%" stop-color="#09090b"/>
          </linearGradient>
        </defs>
        <rect width="400" height="400" fill="url(#pl_v1)"/>
        <circle cx="200" cy="200" r="150" fill="#121215" stroke="#27272a" stroke-width="4"/>
        <circle cx="200" cy="200" r="120" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1.5"/>
        <circle cx="200" cy="200" r="90" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="1.5"/>
        <circle cx="200" cy="200" r="60" fill="#27272a" stroke="#d97706" stroke-width="3"/>
        <circle cx="200" cy="200" r="16" fill="#09090b" stroke="#fafafa" stroke-width="2"/>
        <path d="M110 110 A150 150 0 0 1 290 110" fill="none" stroke="rgba(255,255,255,0.18)" stroke-width="6" stroke-linecap="round"/>
      </svg>
    `)},{id:"pl-cassette-tape",name:"\u041A\u0430\u0441\u0441\u0435\u0442\u0430",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400">
        <defs>
          <linearGradient id="pl_c1" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#1e1b4b"/>
            <stop offset="100%" stop-color="#09090b"/>
          </linearGradient>
        </defs>
        <rect width="400" height="400" fill="url(#pl_c1)"/>
        <rect x="70" y="110" width="260" height="170" rx="16" fill="#18181b" stroke="#3f3f46" stroke-width="3"/>
        <rect x="110" y="145" width="180" height="70" rx="8" fill="#27272a"/>
        <circle cx="150" cy="180" r="20" fill="#09090b" stroke="#a1a1aa" stroke-width="3"/>
        <circle cx="250" cy="180" r="20" fill="#09090b" stroke="#a1a1aa" stroke-width="3"/>
        <rect x="180" y="170" width="40" height="20" rx="3" fill="#3f3f46"/>
        <path d="M95 240 L130 270 L270 270 L305 240 Z" fill="#27272a" stroke="#3f3f46" stroke-width="2"/>
      </svg>
    `)},{id:"pl-spectrum-wave",name:"\u042D\u043A\u0432\u0430\u043B\u0430\u0439\u0437\u0435\u0440",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400">
        <defs>
          <linearGradient id="pl_sp" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#064e3b"/>
            <stop offset="100%" stop-color="#021c16"/>
          </linearGradient>
        </defs>
        <rect width="400" height="400" fill="url(#pl_sp)"/>
        <g transform="translate(60, 110)">
          <rect x="20" y="120" width="16" height="60" rx="4" fill="#10b981"/>
          <rect x="50" y="80" width="16" height="100" rx="4" fill="#10b981"/>
          <rect x="80" y="40" width="16" height="140" rx="4" fill="#34d399"/>
          <rect x="110" y="10" width="16" height="170" rx="4" fill="#6ee7b7"/>
          <rect x="140" y="60" width="16" height="120" rx="4" fill="#34d399"/>
          <rect x="170" y="30" width="16" height="150" rx="4" fill="#6ee7b7"/>
          <rect x="200" y="90" width="16" height="90" rx="4" fill="#10b981"/>
          <rect x="230" y="130" width="16" height="50" rx="4" fill="#059669"/>
        </g>
      </svg>
    `)},{id:"pl-vinyl-groove",name:"\u0412\u0438\u043D\u0438\u043B",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400">
        <defs>
          <linearGradient id="pl_vg_bg" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#27272a"/>
            <stop offset="100%" stop-color="#09090b"/>
          </linearGradient>
        </defs>
        <rect width="400" height="400" fill="url(#pl_vg_bg)"/>
        <circle cx="200" cy="200" r="140" fill="#18181b" stroke="#3f3f46" stroke-width="2"/>
        <circle cx="200" cy="200" r="110" fill="none" stroke="#27272a" stroke-width="2"/>
        <circle cx="200" cy="200" r="80" fill="none" stroke="#27272a" stroke-width="2"/>
        <circle cx="200" cy="200" r="45" fill="#fafafa"/>
        <circle cx="200" cy="200" r="10" fill="#09090b"/>
      </svg>
    `)},{id:"pl-lofi-moon",name:"\u041B\u043E\u0443-\u0444\u0430\u0439",url:t(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400">
        <defs>
          <linearGradient id="pl_lf_bg" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#0f172a"/>
            <stop offset="100%" stop-color="#020617"/>
          </linearGradient>
        </defs>
        <rect width="400" height="400" fill="url(#pl_lf_bg)"/>
        <circle cx="200" cy="180" r="75" fill="#f1f5f9" opacity="0.9"/>
        <circle cx="230" cy="165" r="70" fill="#0f172a"/>
        <path d="M50 290 Q 200 240, 350 290 L 350 350 L 50 350 Z" fill="#1e293b"/>
        <path d="M50 320 Q 200 275, 350 320 L 350 350 L 50 350 Z" fill="#090d16"/>
      </svg>
    `)}];export{p as a,M as b,_ as c,A as d,B as e,G as f};
