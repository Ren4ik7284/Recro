import{a as q}from"./chunk-XJWZGBJA.js";import{c as $}from"./chunk-76A5RFJW.js";import{a as K}from"./chunk-YQMMXOWU.js";import{e as j}from"./chunk-LHT4BQIZ.js";import{Sa as W,i as z,m as E,y as R,z as U}from"./chunk-2G6J33BN.js";var X=class F{audioService=E($);lyricsService=E(q);libraryService=E(j);i18n=E(K);isPipActive=R(!1);isFloatingFallbackActive=R(!1);isDocumentPipSupported=W(()=>typeof window<"u"&&"documentPictureInPicture"in window);pipWindow=null;dom={coverImg:null,titleEl:null,artistEl:null,lineCurrentEl:null,progressBar:null,progressFill:null,timeCurrentEl:null,timeTotalEl:null,btnPlayIcon:null,btnLike:null,btnDislike:null,btnMute:null,backdropEl:null};lastRenderedCoverUrl="";lastRenderedBackdropUrl="";constructor(){typeof window<"u"&&window.addEventListener("beforeunload",()=>{this.closePip()}),U(()=>{if(!this.isPipActive()||!this.pipWindow)return;let e=this.audioService.currentTrack(),i=this.audioService.isPlaying(),t=e?this.libraryService.isTrackFavorite(e):!1,l=e?this.libraryService.isDisliked(e):!1,r=this.audioService.isMuted()||this.audioService.volume()===0;this.updatePipMetaDom(e,i,t,l,r)}),U(()=>{if(!this.isPipActive()||!this.pipWindow)return;let e=this.audioService.currentTrack(),i=this.audioService.currentTime(),t=this.audioService.duration()||0,l=this.lyricsService.currentLyrics(),r=this.lyricsService.currentLyricLine(),n=!!l?.isSynced;this.updatePipProgressDom(e,i,t,r?.text,n)})}async togglePip(){this.isPipActive()||this.isFloatingFallbackActive()?this.closePip():await this.openPip()}async openPip(){if(!(typeof window>"u")){if(this.isDocumentPipSupported())try{await this.openDocumentPip();return}catch(e){console.warn("[PipService] Document PiP failed, falling back to in-app floating player:",e)}this.isFloatingFallbackActive.set(!0),this.lyricsService.setExternalTracking(!0)}}closePip(){if(this.pipWindow){try{this.pipWindow.close()}catch{}this.pipWindow=null}this.lastRenderedCoverUrl="",this.lastRenderedBackdropUrl="",this.dom={coverImg:null,titleEl:null,artistEl:null,lineCurrentEl:null,progressBar:null,progressFill:null,timeCurrentEl:null,timeTotalEl:null,btnPlayIcon:null,btnLike:null,btnDislike:null,btnMute:null,backdropEl:null},this.isPipActive.set(!1),this.isFloatingFallbackActive.set(!1),this.lyricsService.setExternalTracking(!1)}async openDocumentPip(){let e=window.documentPictureInPicture;if(!e)return;if(this.pipWindow)try{this.pipWindow.close()}catch{}let i=await e.requestWindow({width:230,height:380});this.pipWindow=i,this.isPipActive.set(!0),this.lyricsService.setExternalTracking(!0),i.addEventListener("pagehide",()=>{this.closePip()});let t=i.document;t.title="Recro Mini Player",this.injectStyles(t),this.buildMarkup(t,i)}injectStyles(e){let i=e.createElement("style");i.textContent=`
      * {
        box-sizing: border-box;
        margin: 0;
        padding: 0;
        user-select: none;
      }
      body {
        margin: 0;
        padding: 0;
        overflow: hidden;
        background: #090a0f;
        color: #f8fafc;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
        height: 100vh;
        width: 100vw;
        display: flex;
        flex-direction: column;
      }
      .pip-wrapper {
        position: relative;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        width: 100%;
        height: 100%;
        padding: 10px 12px;
        background: rgba(12, 14, 22, 0.96);
        overflow: hidden;
        gap: 6px;
      }
      .pip-ambient-backdrop {
        position: absolute;
        inset: -20px;
        background-size: cover;
        background-position: center;
        filter: blur(40px) saturate(200%);
        opacity: 0.28;
        pointer-events: none;
        z-index: 0;
        transform: scale(1.1);
        transition: background-image 0.5s ease-out;
      }
      .pip-topbar {
        position: relative;
        z-index: 1;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .pip-brand {
        display: flex;
        align-items: center;
        gap: 5px;
        font-size: 9.5px;
        font-weight: 700;
        letter-spacing: 0.8px;
        color: #94a3b8;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      }
      .pip-brand-dot {
        width: 4px;
        height: 4px;
        border-radius: 50%;
        background: #38bdf8;
        box-shadow: 0 0 6px #38bdf8;
      }
      .pip-top-actions {
        display: flex;
        align-items: center;
        gap: 2px;
      }
      .pip-top-btn {
        background: transparent;
        border: none;
        color: #94a3b8;
        cursor: pointer;
        padding: 3px;
        border-radius: 4px;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: color 0.15s, background-color 0.15s;
      }
      .pip-top-btn:hover {
        color: #ffffff;
        background: rgba(255, 255, 255, 0.1);
      }

      /* Square 1:1 Album Cover */
      .pip-cover-wrap {
        position: relative;
        z-index: 1;
        width: 100%;
        aspect-ratio: 1 / 1;
        border-radius: 10px;
        overflow: hidden;
        background: #141622;
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.5);
        border: 1px solid rgba(255, 255, 255, 0.08);
        cursor: pointer;
        flex-shrink: 0;
      }
      .pip-cover {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }

      .pip-meta {
        position: relative;
        z-index: 1;
        display: flex;
        flex-direction: column;
        gap: 1px;
        min-width: 0;
      }
      .pip-title {
        font-size: 12px;
        font-weight: 700;
        color: #ffffff;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        line-height: 1.25;
      }
      .pip-artist {
        font-size: 10px;
        color: #94a3b8;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        line-height: 1.25;
      }

      /* Karaoke Live Lyrics Area */
      .pip-lyrics-box {
        position: relative;
        z-index: 1;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.06);
        border-radius: 6px;
        padding: 3px 6px;
        min-height: 22px;
        display: flex;
        align-items: center;
        justify-content: center;
        text-align: center;
        cursor: pointer;
      }
      .pip-line-current {
        font-size: 10.5px;
        font-weight: 700;
        color: #38bdf8;
        line-height: 1.2;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        text-shadow: 0 0 10px rgba(56, 189, 248, 0.35);
      }
      .pip-line-placeholder {
        font-size: 9.5px;
        color: #64748b;
        font-weight: 500;
        text-shadow: none;
      }

      /* Controls & Progress */
      .pip-bottom {
        position: relative;
        z-index: 1;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .pip-progress-row {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .pip-time {
        font-size: 9px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        color: #64748b;
        min-width: 22px;
      }
      .pip-time-total {
        text-align: right;
      }
      .pip-progress-track {
        flex: 1;
        height: 4px;
        background: rgba(255, 255, 255, 0.12);
        border-radius: 2px;
        cursor: pointer;
        position: relative;
        overflow: hidden;
      }
      .pip-progress-fill {
        height: 100%;
        width: 0%;
        background: linear-gradient(90deg, #38bdf8, #818cf8);
        border-radius: 2px;
        pointer-events: none;
      }

      /* 6 Buttons in a single balanced row */
      .pip-controls {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 2px 0;
      }
      .pip-btn-play {
        width: 30px;
        height: 30px;
        border-radius: 50%;
        background: #ffffff;
        color: #090a0f;
        border: none;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: transform 0.12s, background-color 0.15s;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
        flex-shrink: 0;
      }
      .pip-btn-play:hover {
        transform: scale(1.08);
        background: #e2e8f0;
      }
      .pip-btn-play:active {
        transform: scale(0.95);
      }
      .pip-btn-ctrl {
        background: transparent;
        border: none;
        color: #cbd5e1;
        cursor: pointer;
        padding: 4px;
        border-radius: 4px;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: color 0.15s, transform 0.1s;
      }
      .pip-btn-ctrl:hover {
        color: #ffffff;
      }
      .pip-btn-ctrl:active {
        transform: scale(0.9);
      }
      .pip-btn-ctrl.disliked {
        color: #ef4444;
      }
      .pip-btn-ctrl.liked {
        color: #f43f5e;
      }
      .pip-btn-ctrl.muted {
        color: #ef4444;
      }
    `,e.head.appendChild(i)}buildMarkup(e,i){let t=e.createElement("div");t.className="pip-wrapper";let l=e.createElement("div");l.className="pip-ambient-backdrop",t.appendChild(l),this.dom.backdropEl=l;let r=e.createElement("div");r.className="pip-topbar";let n=e.createElement("div");n.className="pip-brand";let a=e.createElement("span");a.className="pip-brand-dot";let p=e.createElement("span");p.textContent="RECRO MINI",n.appendChild(a),n.appendChild(p),r.appendChild(n);let C=e.createElement("div");C.className="pip-top-actions";let m=e.createElement("button");m.type="button",m.className="pip-top-btn",m.title=this.i18n.t("player.pipExpand"),m.innerHTML=`
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="15 3 21 3 21 9"/>
        <polyline points="9 21 3 21 3 15"/>
        <line x1="21" y1="3" x2="14" y2="10"/>
        <line x1="3" y1="21" x2="10" y2="14"/>
      </svg>
    `,m.addEventListener("click",()=>{try{window.focus(),this.lyricsService.openLyrics()}catch{}}),C.appendChild(m);let v=e.createElement("button");v.type="button",v.className="pip-top-btn",v.title=this.i18n.t("player.pipClose"),v.innerHTML=`
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <line x1="18" y1="6" x2="6" y2="18"/>
        <line x1="6" y1="6" x2="18" y2="18"/>
      </svg>
    `,v.addEventListener("click",()=>this.closePip()),C.appendChild(v),r.appendChild(C),t.appendChild(r);let x=e.createElement("div");x.className="pip-cover-wrap",x.title=this.i18n.t("player.pipExpand"),x.addEventListener("click",()=>{try{window.focus(),this.lyricsService.openLyrics()}catch{}});let M=e.createElement("img");M.className="pip-cover",M.alt="Cover",x.appendChild(M),t.appendChild(x),this.dom.coverImg=M;let L=e.createElement("div");L.className="pip-meta";let S=e.createElement("div");S.className="pip-title",S.textContent="Recro Music";let P=e.createElement("div");P.className="pip-artist",P.textContent="Player",L.appendChild(S),L.appendChild(P),t.appendChild(L),this.dom.titleEl=S,this.dom.artistEl=P;let w=e.createElement("div");w.className="pip-lyrics-box",w.title=this.i18n.t("player.pipExpand"),w.addEventListener("click",()=>{try{window.focus(),this.lyricsService.openLyrics()}catch{}});let T=e.createElement("div");T.className="pip-line-current pip-line-placeholder",T.textContent=this.i18n.t("player.pipIntro"),w.appendChild(T),t.appendChild(w),this.dom.lineCurrentEl=T;let N=e.createElement("div");N.className="pip-bottom";let k=e.createElement("div");k.className="pip-progress-row";let H=e.createElement("span");H.className="pip-time",H.textContent="0:00",k.appendChild(H),this.dom.timeCurrentEl=H;let f=e.createElement("div");f.className="pip-progress-track";let I=e.createElement("div");I.className="pip-progress-fill",f.appendChild(I),f.addEventListener("click",o=>{let s=f.getBoundingClientRect();if(s.width<=0)return;let B=o.clientX-s.left,O=Math.max(0,Math.min(1,B/s.width)),A=this.audioService.duration();A&&A>0&&this.audioService.seek(O*A)}),k.appendChild(f),this.dom.progressBar=f,this.dom.progressFill=I;let D=e.createElement("span");D.className="pip-time pip-time-total",D.textContent="0:00",k.appendChild(D),this.dom.timeTotalEl=D,N.appendChild(k);let c=e.createElement("div");c.className="pip-controls";let d=e.createElement("button");d.type="button",d.className="pip-btn-ctrl",d.title=this.i18n.t("player.dislike"),d.innerHTML=`
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17"/>
      </svg>
    `,d.addEventListener("click",()=>{this.audioService.dislikeCurrentTrack()}),c.appendChild(d),this.dom.btnDislike=d;let g=e.createElement("button");g.type="button",g.className="pip-btn-ctrl",g.title=this.i18n.t("player.prev"),g.innerHTML=`
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <polygon points="19 20 9 12 19 4 19 20"></polygon>
        <line x1="5" y1="19" x2="5" y2="5"></line>
      </svg>
    `,g.addEventListener("click",()=>this.audioService.prev()),c.appendChild(g);let b=e.createElement("button");b.type="button",b.className="pip-btn-play",b.title=this.i18n.t("player.play"),c.appendChild(b),b.addEventListener("click",()=>this.audioService.togglePlay()),this.dom.btnPlayIcon=b;let y=e.createElement("button");y.type="button",y.className="pip-btn-ctrl",y.title=this.i18n.t("player.next"),y.innerHTML=`
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <polygon points="5 4 15 12 5 20 5 4"></polygon>
        <line x1="19" y1="5" x2="19" y2="19"></line>
      </svg>
    `,y.addEventListener("click",()=>this.audioService.next()),c.appendChild(y);let h=e.createElement("button");h.type="button",h.className="pip-btn-ctrl",h.title=this.i18n.t("player.like"),h.innerHTML=`
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path>
      </svg>
    `,h.addEventListener("click",o=>{o.stopPropagation();let s=this.audioService.currentTrack();if(s){let B=this.libraryService.toggleFavorite(s.id,s);this.audioService.updateTrackFavoriteStatus(s.id,B,s)}}),c.appendChild(h),this.dom.btnLike=h;let u=e.createElement("button");u.type="button",u.className="pip-btn-ctrl",u.title=this.i18n.t("player.muteShortcut"),u.innerHTML=`
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
        <path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
      </svg>
    `,u.addEventListener("click",()=>{this.audioService.toggleMute()}),c.appendChild(u),this.dom.btnMute=u,N.appendChild(c),t.appendChild(N),i.addEventListener("keydown",o=>{if(o.code==="Space")o.preventDefault(),this.audioService.togglePlay();else if(o.code==="ArrowLeft")o.preventDefault(),this.audioService.seek(Math.max(0,this.audioService.currentTime()-5));else if(o.code==="ArrowRight"){o.preventDefault();let s=this.audioService.duration()||0;this.audioService.seek(Math.min(s,this.audioService.currentTime()+5))}else o.code==="KeyM"?(o.preventDefault(),this.audioService.toggleMute()):o.code==="Escape"&&this.closePip()}),e.body.appendChild(t)}updatePipMetaDom(e,i,t,l,r){if(this.pipWindow){if(e){let n=this.libraryService.formatCoverUrl(e.coverUrl,e.title,e.artist,240)||e.coverUrl||"";if(this.dom.coverImg&&n&&this.lastRenderedCoverUrl!==n){this.lastRenderedCoverUrl=n;let a=this.dom.coverImg;a.onerror=()=>{a.onerror=null;let p=this.libraryService.getFallbackCoverUrl(e.title,e.artist,240);a.src!==p&&(this.lastRenderedCoverUrl=p,a.src=p)},a.src=n}if(this.dom.backdropEl&&n&&this.lastRenderedBackdropUrl!==n){this.lastRenderedBackdropUrl=n;let a=encodeURI(n).replace(/['"()\\]/g,p=>`\\${p}`);this.dom.backdropEl.style.backgroundImage=`url("${a}")`}this.dom.titleEl&&(this.dom.titleEl.textContent=e.title),this.dom.artistEl&&(this.dom.artistEl.textContent=e.artist||"Unknown Artist")}else this.dom.titleEl&&(this.dom.titleEl.textContent=this.i18n.t("player.noTrack")),this.dom.artistEl&&(this.dom.artistEl.textContent=this.i18n.t("player.startListening"));this.dom.btnPlayIcon&&(i?this.dom.btnPlayIcon.innerHTML=`
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <rect width="4" height="16" x="6" y="4" rx="1"></rect>
            <rect width="4" height="16" x="14" y="4" rx="1"></rect>
          </svg>
        `:this.dom.btnPlayIcon.innerHTML=`
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <polygon points="6 3 20 12 6 21 6 3"></polygon>
          </svg>
        `),this.dom.btnDislike&&this.dom.btnDislike.classList.toggle("disliked",!!l),this.dom.btnLike&&(this.dom.btnLike.classList.toggle("liked",!!t),this.dom.btnLike.innerHTML=`
        <svg width="15" height="15" viewBox="0 0 24 24" fill="${t?"currentColor":"none"}" stroke="currentColor" stroke-width="2">
          <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path>
        </svg>
      `),this.dom.btnMute&&(this.dom.btnMute.classList.toggle("muted",!!r),r?this.dom.btnMute.innerHTML=`
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
            <line x1="22" y1="9" x2="16" y2="15"/>
            <line x1="16" y1="9" x2="22" y2="15"/>
          </svg>
        `:this.dom.btnMute.innerHTML=`
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
          </svg>
        `)}}updatePipProgressDom(e,i,t,l,r){if(!this.pipWindow)return;let n=t>0?Math.min(100,Math.max(0,i/t*100)):0;this.dom.progressFill&&(this.dom.progressFill.style.width=`${n}%`),this.dom.timeCurrentEl&&(this.dom.timeCurrentEl.textContent=this.formatTime(i)),this.dom.timeTotalEl&&(this.dom.timeTotalEl.textContent=this.formatTime(t)),this.dom.lineCurrentEl&&(r&&l?(this.dom.lineCurrentEl.textContent=l,this.dom.lineCurrentEl.className="pip-line-current"):(this.dom.lineCurrentEl.textContent=e?e.title:this.i18n.t("player.pipInstrumental"),this.dom.lineCurrentEl.className="pip-line-current pip-line-placeholder"))}formatTime(e){if(isNaN(e)||e<0||!isFinite(e))return"0:00";let i=Math.floor(e/60),t=Math.floor(e%60);return`${i}:${t<10?"0":""}${t}`}static \u0275fac=function(i){return new(i||F)};static \u0275prov=z({token:F,factory:F.\u0275fac,providedIn:"root"})};export{X as a};
