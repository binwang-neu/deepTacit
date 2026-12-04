/** Scoped user-approved reference stylesheet. Original CSS SHA256: 6f85e495f7114a91012a91a54f5acee522835f83b98695dcd0a8830f1d90b506. No prototype data or scripts. */
export const exactWorkbenchStyles = `

html[data-tacit-surface]{--ink:#263c34;--green:#315f4e;--deep:#234d3d;--muted:#89938b;--line:#e6eae3;--wash:#f4f6f1;--sage:#ecf1e8;--gold:#9c7b43;--white:#fff;--danger:#a5634b}
.dt-exact *{box-sizing:border-box}
html[data-tacit-surface],html[data-tacit-surface]{margin:0;width:100%;height:100%;font-family:"PingFang SC","Microsoft YaHei",Arial,sans-serif;color:var(--ink);background:#fafbf8;-webkit-font-smoothing:antialiased}
.dt-exact button,.dt-exact input,.dt-exact textarea,.dt-exact select{font:inherit}
.dt-exact button{cursor:pointer}
.dt-exact button,.dt-exact a{-webkit-tap-highlight-color:transparent}
/* One control scale for the relation canvas, including links styled as buttons. */
.dt-exact .wg-toolbar,.dt-exact .wg-search{font-family:inherit;color:var(--ink);font-size:12px}
.dt-exact .wg-toolbar a,.dt-exact .wg-toolbar button,.dt-exact .wg-search a,.dt-exact .wg-search button{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:32px;height:32px;padding:0 10px;border:1px solid #dbe3d5;border-radius:7px;background:#fff;color:var(--green);font:inherit;font-size:12px;line-height:1;text-decoration:none;box-shadow:none}
.dt-exact .wg-toolbar a:hover,.dt-exact .wg-toolbar button:hover,.dt-exact .wg-search a:hover,.dt-exact .wg-search button:hover{background:var(--sage);border-color:#b8cbb2;color:var(--green)}
.dt-exact .wg-toolbar [aria-pressed="true"]{background:var(--sage);border-color:#b8cbb2;color:var(--green)}
.dt-exact .wg-controls>a[data-work-zoom]{width:32px;padding:0;font-size:12px}
.dt-exact .wg-controls output{font:inherit;font-size:12px;color:var(--muted);min-width:40px;text-align:center}
.dt-exact .wg-search label,.dt-exact .wg-search input{font:inherit;font-size:12px}
.dt-exact .wg-search input{min-height:32px;height:32px;box-sizing:border-box;border-radius:7px}
html[data-tacit-surface] #work-skills>form>button{color:#fff;font-size:12px}
.dt-exact .dt-matter-grip{opacity:0;flex:none;font-size:16px;letter-spacing:-3px;color:#8c9c85;cursor:grab;touch-action:none;user-select:none;display:inline-flex;align-items:center;justify-content:center;width:18px;min-height:24px}
.dt-exact .matter:hover .dt-matter-grip,.dt-exact .matter:focus-visible .dt-matter-grip{opacity:1}
.dt-exact .matter[draggable="true"]{cursor:grab}
.dt-exact .matter.is-dragging{opacity:.45;cursor:grabbing}
.dt-exact .matter.is-drop-target{box-shadow:inset 0 2px #739366}
html[data-tacit-surface] #model-recovery button[type="submit"]{color:#fff}
html[data-tacit-surface] #model-recovery .dt-recovery-group>form>button[type="submit"]{font-size:12px}
.dt-exact .dt-knowledge-tool-actions{display:flex;align-items:center;gap:10px;flex:none}
.dt-exact .dt-knowledge-lifecycle-tabs{display:inline-flex;align-items:center;gap:3px;width:max-content;padding:3px;margin:0;background:var(--sage);border:1px solid #e2e8dc;border-radius:10px}
.dt-exact .knowledge-wrap{position:relative}
.dt-knowledge-detail-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.dt-knowledge-detail-heading h2{min-width:0;overflow-wrap:anywhere}
#knowledge-detail .dt-knowledge-settings{width:32px;height:32px;min-height:32px;flex:none;display:grid;place-items:center;padding:0;margin:0;border:1px solid var(--line,var(--tacit-border));border-radius:8px;background:transparent;color:var(--green,var(--tacit-text))}
#knowledge-detail .dt-knowledge-settings:hover{background:var(--sage,var(--tacit-layer))}
#knowledge-detail .dt-knowledge-settings .icon{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
#knowledge-management.dt-knowledge-management{position:fixed;inset:var(--dt-knowledge-inset-top,0px) var(--dt-knowledge-inset-right,0px) var(--dt-knowledge-inset-bottom,0px) var(--dt-knowledge-inset-left,0px);margin:auto;width:min(420px,calc(100vw - var(--dt-knowledge-inset-left,0px) - var(--dt-knowledge-inset-right,0px) - 32px));max-height:calc(100dvh - var(--dt-knowledge-inset-top,0px) - var(--dt-knowledge-inset-bottom,0px) - 32px);overflow:auto;padding:18px 20px;border:1px solid var(--line,var(--tacit-border));border-radius:12px;background:var(--dsw-alias-bg-rest,var(--tacit-bg));color:var(--tacit-text);box-shadow:0 16px 52px #20312439}
#knowledge-management::backdrop{background:#27352133;pointer-events:none}
.dt-knowledge-management-header{display:flex;align-items:center;justify-content:space-between;gap:12px}
#knowledge-management .dt-knowledge-management-header h3{font-size:16px;line-height:1.5;margin:0}
#knowledge-management p{font-size:13px;line-height:1.65;margin:8px 0;color:var(--tacit-secondary)}
#knowledge-management .dt-knowledge-management-subject{color:inherit;font-weight:550;overflow-wrap:anywhere}
.dt-knowledge-management-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:14px}
#knowledge-management form{margin:0;padding:0}
#knowledge-management button[type=submit]{font-size:12px;line-height:18px;min-height:32px;padding:5px 10px}
#knowledge-management [data-knowledge-action-status]:empty{margin:0}
#knowledge-detail>[data-knowledge-save-result]:empty{margin:0}
.dt-knowledge-lifecycle-label{font-size:11px;color:var(--muted);margin:0 14px}

.dt-exact button:focus-visible,.dt-exact a:focus-visible,.dt-exact input:focus-visible,.dt-exact textarea:focus-visible,.dt-exact select:focus-visible{outline:2px solid #7a9e85;outline-offset:3px}
.dt-exact [hidden]{display:none!important}
.dt-exact button:disabled{opacity:.5;cursor:default}
.dt-exact .icon{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;flex:none}
.dt-exact .logo{display:flex;align-items:center;justify-content:center;flex:none;color:var(--green)}
.dt-exact .logo svg{width:100%;height:100%;fill:currentColor}
.dt-exact .logo.small{width:24px;height:20px}
.dt-exact .logo.large{width:33px;height:26px}
.dt-exact .muted{color:var(--muted)}
.dt-exact .tiny{font-size:11px}
.dt-exact .sr-only{position:absolute;clip:rect(0,0,0,0);width:1px;height:1px;overflow:hidden}
.dt-exact .demo-bar{height:34px;padding:0 23px;background:#f0f3ec;border-bottom:1px solid #e1e7dc;display:flex;align-items:center;justify-content:space-between;font-size:10px;color:#7c897b;letter-spacing:.2px}
.dt-exact .demo-bar b{font-weight:550;color:#64745e}
.dt-exact .demo-controls{display:flex;align-items:center;gap:8px}
.dt-exact .demo-bar select{font-size:10px;color:#52674f;border:0;background:transparent;max-width:150px;padding:1px 4px}
.dt-exact{height:calc(100dvh - 34px);display:grid;grid-template-columns:192px minmax(0,1fr);overflow:hidden}
.dt-exact .sidebar{padding:28px 16px 16px;background:#f4f6f0;border-right:1px solid var(--line);display:flex;flex-direction:column;min-height:0}
.dt-exact .brand{display:flex;align-items:center;gap:9px;padding:0 8px 25px;font-size:21px;font-weight:650;letter-spacing:-.6px}
.dt-exact .new-case{inline-size:100%;align-self:center;background:#fff;border:1px solid #dbe3d3;min-height:38px;border-radius:8px;display:flex;align-items:center;justify-content:center;gap:7px;color:#466647;font-size:12px;box-shadow:0 2px 4px #37452503}
.dt-exact .side-label{font-size:10px;color:#9aa391;letter-spacing:.6px;margin:29px 12px 12px}
.dt-exact .matters{display:flex;flex-flow:column nowrap;gap:5px}
.dt-exact .matter{display:flex;align-items:center;gap:9px;width:100%;text-align:left;border:0;border-radius:8px;padding:12px 11px;font-size:12px;line-height:1.6;background:transparent;color:#7c8877}
.dt-exact .matter.active{background:#e7eddf;color:#3c5d3e}
.dt-exact .matter .dot{width:6px;height:6px;border-radius:50%;background:#739366;flex:none}
.dt-exact .matter:not(.active) .dot{background:#c0c9b9}
.dt-exact .matter .name{flex:1;min-width:0}
.dt-exact .matter .chevron{width:12px;color:#84957d}
.dt-exact .side-bottom{margin-top:auto;padding:20px 10px 0;border-top:1px solid #e2e8dc;color:#89937f;display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:10px}
.dt-exact .avatar{width:25px;height:25px;border-radius:50%;display:grid;place-items:center;font-size:10px;background:#e3e9db;color:#66785c}
.dt-exact .side-settings{background:transparent;border:0;padding:4px;color:#8d9982;display:flex}
.dt-exact .workspace{display:flex;flex-direction:column;min-height:0;min-width:0}
.dt-exact .topbar{height:78px;flex:none;padding:0 28px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line);background:#fff;gap:18px}
.dt-exact .title-stack .eyebrow{font-size:9px;color:#9da697;letter-spacing:1.3px;margin-bottom:5px}
.dt-exact .title-row{display:flex;align-items:center;gap:9px;min-width:0}
.dt-exact .title-row h1{font-size:18px;font-weight:570;letter-spacing:-.35px;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dt-exact .plain-icon{border:0;background:transparent;padding:6px;color:#9da895;display:inline-flex;align-items:center;justify-content:center;border-radius:6px;flex:none}
.dt-exact .plain-icon:hover{background:#f0f4ec;color:#4f7254}
.dt-exact .plain-icon .icon{width:15px;height:15px}
.dt-exact .top-actions{display:flex;align-items:center;gap:16px;flex:none;font-size:11px;color:#7a8771}
.dt-exact :is(.top-source,.quick-use){background:transparent}
.dt-exact .top-source{display:flex;align-items:center;gap:6px;padding:7px 1px;border:0;color:#6a7f61;font-size:11px;white-space:nowrap}
.dt-exact .notification-anchor{position:relative}
.dt-exact .bell{display:flex;align-items:center;justify-content:center;border:0;border-radius:7px;width:31px;height:31px;background:transparent;color:#839178;position:relative}
.dt-exact .bell:hover{background:#edf2e8}
.dt-exact .bell .unread{position:absolute;top:5px;right:5px;width:5px;height:5px;background:#b79c62;border:1px solid white;border-radius:50%}
.dt-exact .popover{position:absolute;top:42px;right:-10px;width:330px;border:1px solid #dfe6d9;background:#fff;border-radius:13px;box-shadow:0 17px 60px #1f3f2524;z-index:30;padding:16px}
.dt-exact .popover-head{display:flex;align-items:center;justify-content:space-between;padding:0 0 12px;border-bottom:1px solid var(--line);font-size:12px}
.dt-exact .popover-head span{font-size:10px;color:#a1ab98}
.dt-exact .notification-list{max-height:385px;overflow:auto}
.dt-exact .notification{padding:13px 0;border-bottom:1px solid #eff2eb;display:flex;gap:10px}
.dt-exact .notification:last-child{border:0}
.dt-exact .notification .mini-dot{width:6px;height:6px;border-radius:50%;background:#8da27c;flex:none;margin-top:6px}
.dt-exact .notification p{font-size:11px;line-height:1.7;margin:0 0 4px;color:#61745a}
.dt-exact .notification time{font-size:9px;color:#abb3a3}
.dt-exact .work-area{padding:14px 27px 13px;background:#fff;flex:none}
.dt-exact .work-strip{border:1px solid #e2e9db;border-radius:9px;padding:10px 12px;display:flex;align-items:center;gap:11px;background:#f7f9f3;min-height:59px}
.dt-exact .activity-icon{width:26px;height:26px;border-radius:50%;background:#e8efdf;display:grid;place-items:center;flex:none;color:#6b8a58}
.dt-exact .spinner{display:block;width:13px;height:13px;border:2px solid #c8d8b9;border-top-color:#6b8e54;border-right-color:#6b8e54;border-radius:50%;animation:spin 1.1s linear infinite}
.dt-exact .work-description{flex:1;min-width:0}
.dt-exact .work-first{display:flex;align-items:center;gap:10px;min-width:0}
.dt-exact .work-first .label{font-size:9px;color:#8c9980;white-space:nowrap}
.dt-exact .work-first strong{font-size:11px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dt-exact .work-second{font-size:10px;color:#8b997f;margin-top:4px;display:flex;align-items:center;gap:10px}
.dt-exact .progress-fraction{font-variant-numeric:tabular-nums;color:#6d875e;font-size:10px}
.dt-exact .mini-progress{width:70px;height:3px;border-radius:9px;background:#e2e9da;overflow:hidden}
.dt-exact .mini-progress i{display:block;height:100%;width:83.333%;background:#87a16e;border-radius:inherit}
.dt-exact .work-actions{display:flex;align-items:center;gap:10px;flex:none}
.dt-exact .work-link{background:transparent;border:0;padding:3px;font-size:10px;color:#87977b;white-space:nowrap}
.dt-exact .stop-button{width:29px;height:29px;border:1px solid #d9e3cf;border-radius:50%;background:white;display:grid;place-items:center;color:#7c8b6d;position:relative;flex:none}
.dt-exact .stop-button .stop-square{width:9px;height:9px;border:1.5px solid currentColor;border-radius:2px}
.dt-exact .stop-button:hover{border-color:#aebfa0;background:#f5f8f0;color:#576e46}
.dt-exact .tooltip{position:absolute;right:-4px;top:36px;background:#304633;color:white;white-space:nowrap;border-radius:5px;font-size:10px;padding:5px 8px;opacity:0;pointer-events:none;transition:opacity .15s;z-index:25}
.dt-exact .stop-button:hover .tooltip,.dt-exact .stop-button:focus-visible .tooltip{opacity:1}
.dt-exact .continue-button{font-size:11px;background:#315f4e;color:white;border:0;border-radius:6px;padding:7px 11px;white-space:nowrap}
.dt-exact .continue-button:hover:not(:disabled){background:var(--deep)}
.dt-exact .work-strip.error{border-color:#e9dac5;background:#fffcf6}
.dt-exact .work-strip.error .activity-icon{background:#f6ebd7;color:#a78a52}
.dt-exact .work-strip.stopped{background:#f7f8f5}
.dt-exact .work-strip.stopped .activity-icon{background:#e9ece4;color:#929f85}
.dt-exact .work-strip .recovery-button{background:#fff;border:1px solid #d5bd8a;color:#967335;padding:6px 10px;border-radius:6px;font-size:10px}
.dt-exact .mobile-switch{display:none}
.dt-exact .body-grid{display:grid;grid-template-columns:minmax(370px,1fr) minmax(385px,.88fr);flex:1;min-height:0;border-top:1px solid #edf0e8}
.dt-exact .conversation-panel{display:flex;flex-direction:column;min-height:0;background:white;position:relative;min-width:0}
.dt-exact .conversation-heading{padding:19px 28px 4px;display:flex;align-items:center;justify-content:space-between;font-size:12px;color:#53694f;font-weight:550}
.dt-exact .conversation-heading span{font-weight:400;font-size:9px;color:#a3ad9a}
.dt-exact .conversation-scroll{overflow:auto;flex:1;padding:18px 28px 14px;scroll-behavior:smooth}
.dt-exact .date-line{text-align:center;color:#b1b9a7;font-size:9px;margin:0 0 25px}
.dt-exact .message{margin-bottom:27px;font-size:12px;line-height:1.95}
.dt-exact .message.user{margin-left:45px;border-radius:12px 12px 3px 12px;background:#f0f4e9;color:#536248;padding:13px 16px}
.dt-exact .message.user p{margin:0}
.dt-exact .assistant-head{display:flex;align-items:center;gap:8px;color:#597449;font-size:10px;font-weight:550;margin-bottom:9px}
.dt-exact .assistant-body{padding-left:32px;color:#65715b}
.dt-exact .assistant-body p{margin:0 0 10px}
.dt-exact .assistant-body strong{font-weight:550;color:#3c5842}
.dt-exact .message .muted{color:#a4ad98}
.dt-exact .message ul{padding:0;margin:0 0 11px;list-style:none}
.dt-exact .message li{position:relative;padding-left:12px;margin-bottom:5px}
.dt-exact .message li:before{position:absolute;content:"";width:3px;height:3px;border-radius:50%;background:#a0b28c;left:0;top:11px}
.dt-exact .inline-link{border:0;background:transparent;font-size:11px;color:#64845a;padding:0;display:inline-flex;align-items:center;gap:4px}
.dt-exact .inline-link:hover{color:#315f4e;text-decoration:underline}
.dt-exact .inline-link .icon{width:12px;height:12px}
.dt-exact .update-inline{margin:14px 0 10px;padding:13px 14px;border:1px solid #e3e9db;border-radius:8px;background:#fcfdf9}
.dt-exact .update-eyebrow{font-size:9px;color:#96a384;letter-spacing:.2px;margin-bottom:6px;display:flex;align-items:center;gap:5px}
.dt-exact .update-inline .inline-title{font-size:11px;font-weight:550;color:#506d44;margin-bottom:5px}
.dt-exact .update-inline p{font-size:10px;line-height:1.85;color:#95a085;margin-bottom:8px}
.dt-exact .message-time{font-size:9px;color:#b3bba9;padding-left:32px;margin-top:7px}
.dt-exact .composer-area{padding:8px 26px 19px;flex:none;background:#fff}
.dt-exact .composer{border:1px solid #dce5d2;border-radius:12px;background:#fbfcf8;padding:12px 13px 11px;box-shadow:0 4px 15px #455e2504}
.dt-exact .composer:focus-within{border-color:#9cb58a;box-shadow:0 0 0 3px #eef3e8}
.dt-exact .composer textarea{display:block;width:100%;resize:none;border:0;outline:none!important;background:transparent;min-height:49px;max-height:130px;font-size:12px;line-height:1.7;color:#475e40;padding:0}
.dt-exact .composer textarea::placeholder{color:#a2ad95}
.dt-exact .composer-foot{display:flex;align-items:center;justify-content:space-between;margin-top:7px}
.dt-exact .attach-anchor{position:relative}
.dt-exact .attach-button{display:flex;align-items:center;gap:5px;border:0;background:transparent;color:#8c9d7b;font-size:10px;padding:4px 1px}
.dt-exact .attach-button .icon{width:15px;height:15px}
.dt-exact .send-button{background:var(--green);color:white;border:0;width:30px;height:30px;border-radius:8px;display:grid;place-items:center}
.dt-exact .send-button:hover:not(:disabled){background:var(--deep)}
.dt-exact .send-button:disabled{background:#9eaf92}
.dt-exact .send-button .icon{width:15px;height:15px}
.dt-exact .attach-menu{position:absolute;bottom:36px;left:-2px;padding:6px;background:#fff;border:1px solid #dee6d5;border-radius:9px;width:190px;box-shadow:0 12px 40px #233c2720;z-index:20}
.dt-exact .attach-menu button{display:flex;align-items:center;gap:8px;width:100%;font-size:11px;padding:10px;border:0;background:transparent;color:#617954;text-align:left;border-radius:6px}
.dt-exact .attach-menu button:hover{background:#f1f5eb}
.dt-exact .attach-menu .icon{width:15px;height:15px}
.dt-exact .attached-list{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:7px}
.dt-exact .attached-tag{font-size:10px;display:inline-flex;gap:6px;align-items:center;background:#edf2e7;border-radius:5px;color:#6c805a;padding:3px 7px}
.dt-exact .attached-tag button{background:transparent;border:0;color:#a2ad95;padding:0;font-size:12px}
.dt-exact .result-panel{background:#fafbf7;border-left:1px solid #e6ebe0;min-width:0;display:flex;flex-direction:column;min-height:0}
.dt-exact .result-head{padding:20px 23px 0;flex:none}
.dt-exact .result-title{display:flex;align-items:center;justify-content:space-between;margin-bottom:16px}
.dt-exact .result-title h2{font-size:12px;font-weight:550;margin:0;color:#50664a}
.dt-exact .result-title span{font-size:9px;color:#a2ad96}
.dt-exact .result-tabs{display:flex;border-bottom:1px solid #e0e7d9;gap:22px}
.dt-exact .result-tab{font-size:12px;display:flex;align-items:center;gap:6px;border:0;background:transparent;padding:0 0 12px;color:#9aa78d;position:relative}
.dt-exact .result-tab .icon{width:15px;height:15px}
.dt-exact .result-tab[aria-selected=true]{color:#3f6849;font-weight:550}
.dt-exact .result-tab[aria-selected=true]:after{content:"";position:absolute;bottom:-1px;left:0;right:0;height:2px;background:#577f4d;border-radius:2px}
.dt-exact .result-count{font-size:9px;color:#99a78e;background:#eef2e7;border-radius:4px;padding:1px 5px;font-weight:400}
.dt-exact .result-tab[aria-selected=true] .result-count{background:#e7eddf;color:#6a8c59}
.dt-exact .result-scroll{padding:18px 23px 20px;flex:1;overflow:auto;min-height:0;scrollbar-gutter:stable}
.dt-exact .knowledge-tools{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:14px}
.dt-exact .filter-row{display:flex;gap:5px}
.dt-exact .filter{font-size:9px;padding:5px 9px;border:1px solid transparent;background:transparent;border-radius:5px;color:#9da88f}
.dt-exact .filter[aria-pressed=true]{background:#edf2e7;border-color:#e4ebdb;color:#738960}
.dt-exact .search-box{display:block;width:100%;border:1px solid #dae4d0;border-radius:7px;font-size:11px;padding:8px 10px;background:#fff;margin-bottom:12px;color:#617350}
.dt-exact .knowledge-list{display:flex;flex-direction:column;gap:10px}
.dt-exact .knowledge-card{display:block;text-align:left;border:1px solid #e3e9dc;background:white;border-radius:10px;padding:15px 15px 12px;width:100%;transition:border-color .15s,box-shadow .15s;position:relative}
.dt-exact .knowledge-card:hover{border-color:#b3c6a3;box-shadow:0 4px 15px #3d60260a}
.dt-exact .knowledge-card:hover .card-arrow{transform:translateX(3px);color:#71935e}
.dt-exact .card-top{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}
.dt-exact .tag{font-size:8px;border-radius:4px;padding:3px 6px;display:inline-flex;align-items:center;gap:4px;font-weight:400;white-space:nowrap;line-height:1.3}
.dt-exact .tag.neutral{color:#9ca58f;background:#f5f7f1}
.dt-exact .tag.verified{color:#80946a;background:#f0f4e9}
.dt-exact .tag.limited{color:#ac9163;background:#fbf6e9}
.dt-exact .tag.public{color:#497759;background:#eaf2e7}
.dt-exact .knowledge-card h3{margin:0 18px 8px 0;font-weight:550;color:#4a6444;font-size:12px;line-height:1.6}
.dt-exact .knowledge-card p{margin:0 0 13px;color:#99a38e;font-size:10px;line-height:1.8}
.dt-exact .card-meta{font-size:9px;color:#a3ae95;display:flex;align-items:center;justify-content:space-between;gap:10px}
.dt-exact .meta-left{display:flex;align-items:center;gap:10px}
.dt-exact .meta-left span{display:inline-flex;align-items:center;gap:4px}
.dt-exact .meta-left .icon{width:11px;height:11px}
.dt-exact .card-arrow{width:13px;height:13px;color:#b8c2ac;transition:transform .2s}
.dt-exact .result-bottom{padding:10px 23px 12px;border-top:1px solid #e7ecdf;display:flex;align-items:center;gap:6px;font-size:9px;color:#9baa8b;background:#f7faf2;flex:none}
.dt-exact .result-bottom i{width:5px;height:5px;background:#8eaa79;border-radius:50%}
.dt-exact .result-bottom button{padding:0;border:0;background:transparent;color:inherit;display:inline-flex;align-items:center;gap:6px;font-size:inherit}
.dt-exact .skill-card{background:#fff;border:1px solid #dfe7d5;border-radius:12px;overflow:hidden}
.dt-exact .skill-cover{padding:23px 20px 18px;background:linear-gradient(140deg,#f4f7ed,#edf3e6);border-bottom:1px solid #e4ebdb;position:relative}
.dt-exact .skill-cover .cover-icon{width:39px;height:43px;background:#e2ebd8;display:grid;place-items:center;color:#6c8a55;border-radius:7px 10px 10px 7px;border-left:3px solid #a0b88b;margin-bottom:18px}
.dt-exact .skill-cover .cover-icon .icon{width:22px;height:22px}
.dt-exact .version-tag{position:absolute;top:25px;right:20px;color:#9aac8a;font-size:9px;border:1px solid #d8e3cc;border-radius:5px;padding:4px 7px}
.dt-exact .skill-cover h3{font-size:19px;line-height:1.5;letter-spacing:-.3px;font-weight:550;margin:0 0 9px;color:#3e6041}
.dt-exact .skill-cover p{font-size:10px;line-height:1.9;color:#899b79;margin:0;max-width:28em}
.dt-exact .skill-body{padding:17px 20px 20px}
.dt-exact .skill-state{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-bottom:17px}
.dt-exact .skill-state .plain-version{font-size:9px;color:#a8b39b;margin-left:auto}
.dt-exact .mini-label{font-size:9px;color:#a3ad98;margin:0 0 11px;letter-spacing:.4px}
.dt-exact .capability-list{display:grid;gap:9px;margin:0 0 18px}
.dt-exact .capability-item{display:flex;align-items:flex-start;gap:8px;font-size:10px;line-height:1.6;color:#738666}
.dt-exact .capability-item span{width:16px;height:16px;border-radius:4px;background:#f3f6ee;color:#a5b498;font-size:8px;display:grid;place-items:center;flex:none;margin-top:1px}
.dt-exact .skill-use{font-size:10px;line-height:1.8;color:#96a28a;padding:12px;background:#f8faf5;border-radius:7px}
.dt-exact .skill-use strong{color:#718765;font-weight:500}
.dt-exact .skill-validation{display:flex;gap:15px;margin:16px 0;font-size:9px;color:#96a786;flex-wrap:wrap}
.dt-exact .skill-validation span{display:inline-flex;align-items:center;gap:4px}
.dt-exact .skill-validation .icon{width:12px;height:12px}
.dt-exact .skill-actions{display:flex;align-items:center;gap:7px}
.dt-exact .button{border:1px solid #dce6d3;background:#fff;color:#799268;font-size:10px;border-radius:6px;padding:8px 11px;display:inline-flex;align-items:center;justify-content:center;gap:5px;line-height:1.4}
.dt-exact .button .icon{width:13px;height:13px}
.dt-exact .button:hover{background:#f3f7ed;border-color:#bfd1af}
.dt-exact .button.primary{background:var(--green);color:#fff;border-color:var(--green)}
.dt-exact .button.primary:hover:not(:disabled){background:var(--deep);border-color:var(--deep)}
.dt-exact .button.wide{width:100%}
.dt-exact .skill-bottom-actions{display:flex;justify-content:space-between;align-items:center;padding-top:13px;border-top:1px solid #edf0e7;margin-top:17px}
.dt-exact .skill-linked{margin-top:14px;padding:14px 1px;color:#a1ad94;font-size:9px;line-height:1.8;display:flex;justify-content:space-between;gap:14px}
.dt-exact .skill-linked b{display:block;color:#7e936d;font-size:10px;font-weight:500;margin-bottom:4px}
.dt-exact .empty{padding:46px 23px;text-align:center;color:#9ca992;font-size:11px;line-height:1.9}
.dt-exact .empty h3{font-size:15px;color:#78906a;font-weight:500;margin:12px 0}
.dt-exact .empty .icon{width:32px;height:32px;stroke-width:1.2}
.dt-exact .drawer{margin:0 0 0 auto;position:fixed;right:0;top:0;height:100dvh;max-height:100dvh;width:min(690px,92vw);max-width:none;border:0;border-left:1px solid #dfe6d9;background:#fff;color:var(--ink);padding:0;box-shadow:-12px 0 65px #1f3a251c;overflow:hidden}
.dt-exact .drawer::backdrop,.dt-exact .modal::backdrop{background:#25382c35;backdrop-filter:blur(2px)}
.dt-exact .drawer[open]{display:flex;flex-direction:column;animation:drawer-in .2s ease-out}
.dt-exact .drawer-head{height:75px;display:flex;align-items:center;justify-content:space-between;padding:0 26px;border-bottom:1px solid var(--line);gap:18px;flex:none}
.dt-exact .drawer-head h2{font-size:15px;font-weight:550;margin:0;color:#46643e}
.dt-exact .drawer-head p{font-size:9px;color:#a2ae96;margin:5px 0 0}
.dt-exact .close-button{width:28px;height:28px;background:#f4f7ef;border:0;border-radius:50%;display:grid;place-items:center;color:#9aaa8a;flex:none}
.dt-exact .close-button .icon{width:14px;height:14px}
.dt-exact .drawer-body{padding:26px;overflow:auto;flex:1;min-height:0}
.dt-exact .reader-kicker{display:flex;align-items:center;gap:7px;margin-bottom:14px}
.dt-exact .reader-title{font-size:24px;line-height:1.55;letter-spacing:-.5px;font-weight:550;color:#3e5f3d;margin:0 0 14px}
.dt-exact .reader-summary{font-size:13px;line-height:1.9;color:#839676;margin:0 0 23px}
.dt-exact .reader-section{margin-top:25px}
.dt-exact .reader-section h3{font-size:11px;color:#5a7a4f;font-weight:550;margin:0 0 13px;display:flex;align-items:center;gap:6px}
.dt-exact .reader-section p,.dt-exact .reader-section li{font-size:12px;color:#819575;line-height:1.95}
.dt-exact .reader-section p{margin:0 0 10px}
.dt-exact .reader-section ul{margin:0;padding-left:17px}
.dt-exact .rule-formula{padding:18px 19px;background:#f6f9f1;border-left:2px solid #a3bc8d;border-radius:0 7px 7px 0;font-size:13px;line-height:1.95;color:#617b52}
.dt-exact .boundary{background:#fffcf5;border:1px solid #eee4ce;padding:13px 15px;border-radius:7px;color:#a18a5d!important;font-size:11px!important;line-height:1.9}
.dt-exact .boundary b{font-weight:550}
.dt-exact .reader-table{width:100%;border-collapse:collapse;font-size:11px;margin-top:12px}
.dt-exact .reader-table th{text-align:left;color:#a0ac92;font-weight:400;font-size:9px;padding:10px 8px;border-bottom:1px solid #e1e9d9;background:#f8faf5}
.dt-exact .reader-table td{vertical-align:top;line-height:1.8;color:#7d9271;padding:12px 8px;border-bottom:1px solid #edf1e7}
.dt-exact .reader-table td:first-child{white-space:nowrap;color:#5e7a52}
.dt-exact .source-row{padding:12px 13px;background:#fafcf7;border:1px solid #e5ebde;border-radius:7px;margin-bottom:9px}
.dt-exact .source-row-header{display:flex;align-items:center;justify-content:space-between;font-size:10px;color:#748e64;margin-bottom:7px}
.dt-exact .source-row p{font-size:11px;line-height:1.9;margin:0 0 6px;color:#97a68a}
.dt-exact .source-row small{font-size:9px;color:#afbaa2}
.dt-exact .source-version{font-family:monospace;font-size:9px;color:#aab79d}
.dt-exact .reader-use{display:flex;align-items:center;justify-content:space-between;gap:20px;border:1px solid #dce8d3;border-radius:8px;padding:14px 15px;background:#f6faf1}
.dt-exact .reader-use strong{font-size:12px;font-weight:500;color:#668153}
.dt-exact .reader-use p{font-size:10px;margin:5px 0 0}
.dt-exact .drawer-footer{padding:15px 26px;display:flex;justify-content:space-between;align-items:center;gap:12px;border-top:1px solid var(--line);background:#fff;flex:none}
.dt-exact .drawer-footer .tiny{color:#a4b096;font-size:9px}
.dt-exact .disclosure{margin-top:22px;padding-top:16px;border-top:1px solid #e6ecde}
.dt-exact .disclosure summary{font-size:10px;color:#96a789;cursor:pointer}
.dt-exact .disclosure p{font-size:10px;color:#a4b198;line-height:1.9}
.dt-exact .change-list{display:grid;gap:0}
.dt-exact .change{display:grid;grid-template-columns:58px 1fr;gap:15px;border-bottom:1px solid #edf1e6;padding:14px 0}
.dt-exact .change time{font-size:10px;color:#a9b69b;font-variant-numeric:tabular-nums}
.dt-exact .change strong{font-size:11px;font-weight:500;color:#6b875b}
.dt-exact .change p{font-size:10px;color:#a1af93;line-height:1.8;margin:5px 0 0}
.dt-exact .source-card{padding:17px;border:1px solid #e2ead9;border-radius:9px;margin-bottom:12px;background:#fcfdf9}
.dt-exact .source-card-title{display:flex;align-items:center;gap:9px;color:#688858;font-size:12px;font-weight:500;margin-bottom:9px}
.dt-exact .source-card .source-icon{padding:6px;border:1px solid #e3ebda;background:white;border-radius:6px;color:#87a072;display:inline-flex}
.dt-exact .source-card p{font-size:11px;line-height:1.9;color:#98a78a;margin:0 0 11px}
.dt-exact .source-card-foot{display:flex;align-items:center;justify-content:space-between;font-size:9px;color:#a8b59a}
.dt-exact .source-card-foot button{border:0;background:transparent;color:#8fa27d;font-size:9px;padding:3px}
.dt-exact .add-source-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:19px 0}
.dt-exact .add-source-choice{border:1px solid #e1e9d7;border-radius:8px;padding:15px 12px;background:#fcfdf9;display:flex;align-items:center;gap:10px;font-size:11px;color:#88a072}
.dt-exact .add-source-choice .icon{width:18px;height:18px;color:#9bad89}
.dt-exact .source-input{border:1px solid #dde8d3;border-radius:8px;padding:14px;margin-top:14px;background:#f8fbf3}
.dt-exact .field-label{display:block;font-size:10px;color:#849a71;margin:0 0 8px}
.dt-exact .input,.dt-exact .textarea{width:100%;border:1px solid #dae5cf;border-radius:7px;padding:10px 11px;background:#fff;color:#6c875b;font-size:11px;line-height:1.7}
.dt-exact .textarea{min-height:95px;resize:vertical}
.dt-exact .source-input .button{margin-top:10px}
.dt-exact .source-help{font-size:10px;line-height:1.9;color:#a5b396}
.dt-exact .recovery-banner{padding:18px 19px;border:1px solid #e8dcc4;border-radius:9px;background:#fffdf7;color:#a68a55;margin-bottom:23px}
.dt-exact .recovery-banner h3{font-size:13px;font-weight:500;margin:0 0 9px;color:#92723a}
.dt-exact .recovery-banner p{font-size:11px;line-height:1.9;margin:0}
.dt-exact .recovery-facts{display:grid;grid-template-columns:105px 1fr;gap:13px;font-size:11px;line-height:1.8;margin:20px 0}
.dt-exact .recovery-facts dt{color:#a6b099}
.dt-exact .recovery-facts dd{margin:0;color:#769064}
.dt-exact .check{display:flex;align-items:flex-start;gap:8px;font-size:11px;line-height:1.8;color:#8ba079;cursor:pointer}
.dt-exact .check input{accent-color:#64874e;margin-top:4px}
.dt-exact .modal{max-width:480px;width:calc(100vw - 34px);border:1px solid #dae5d0;border-radius:14px;padding:24px;box-shadow:0 20px 100px #1a382a2b;color:#56734b;background:#fff}
.dt-exact .modal-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:20px}
.dt-exact .modal-head h2{font-size:17px;font-weight:500;margin:0}
.dt-exact .modal p{font-size:12px;color:#94a583;line-height:1.9}
.dt-exact .modal-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:20px}
.dt-exact .toast-region{position:fixed;right:24px;bottom:22px;display:flex;flex-direction:column;align-items:flex-end;gap:10px;z-index:150;pointer-events:none}
.dt-exact .toast{max-width:360px;background:#fff;border:1px solid #dae6d0;box-shadow:0 10px 35px #29422420;border-radius:9px;padding:13px 15px;display:flex;gap:9px;align-items:center;color:#6e8d5e;font-size:11px;line-height:1.7;animation:toast-in .2s ease-out;pointer-events:auto}
.dt-exact .toast>.icon{width:15px;height:15px}
.dt-exact .toast button{padding:0;border:0;background:transparent;display:flex;color:#adbaa0;margin-left:5px}
.dt-exact .toast button .icon{width:12px;height:12px}
.dt-exact .file-tabs{display:flex;gap:7px;margin-bottom:18px;overflow:auto}
.dt-exact .file-tab{background:#f5f8ef;color:#9eae8c;border:1px solid #e5ecdc;border-radius:5px;padding:6px 9px;font-size:9px;white-space:nowrap}
.dt-exact .file-tab.active{background:#eaf1e1;color:#708e5c;border-color:#d3e2c6}
.dt-exact .file-preview{font-family:ui-monospace,"SFMono-Regular","PingFang SC",monospace;font-size:11px;line-height:1.95;color:#859b72;background:#f8faf5;border:1px solid #e7ecdf;border-radius:8px;padding:18px;white-space:pre-wrap;overflow-wrap:anywhere}
.dt-exact .trial-box{background:#f6faf0;border:1px solid #dfe9d3;border-radius:8px;padding:16px;margin:18px 0}
.dt-exact .trial-box h3{font-size:12px;font-weight:500;color:#658451;margin:0 0 11px}
.dt-exact .trial-box p{font-size:11px;line-height:1.9;color:#96a888;margin:0 0 10px}
.dt-exact .trial-checks{display:grid;gap:9px;margin-top:17px}
.dt-exact .trial-checks span{font-size:10px;display:flex;gap:6px;align-items:center;color:#8ba078}
.dt-exact .trial-checks .icon{width:12px;height:12px}
.dt-exact .new-start{padding:40px 28px;display:grid;place-items:center;height:100%}
.dt-exact .new-start-inner{max-width:430px;width:100%}
.dt-exact .new-start h2{font-size:25px;font-weight:500;letter-spacing:-.4px;color:#597449;margin:0 0 12px}
.dt-exact .new-start p{font-size:11px;color:#a3b192;line-height:1.9;margin:0 0 25px}
.dt-exact .new-start .composer{background:white}
.dt-exact .small-hr{border:0;border-top:1px solid #e5ebdd;margin:23px 0}
.dt-exact .blank-preview{padding:25px;color:#a2b093;font-size:11px;line-height:1.9}
.dt-exact .loading-note{display:flex;gap:9px;align-items:center}
.dt-exact .product-hint{font-size:9px;color:#a8b69b;margin-top:17px;line-height:1.7}
.dt-exact .knowledge-card p{color:#7d8c72}
.dt-exact .knowledge-card .card-meta{color:#8c9d7f}
.dt-exact .skill-cover p{color:#7d926e}
.dt-exact .reader-summary{color:#798f6b}
.dt-exact .reader-section p,.dt-exact .reader-section li{color:#728866}
.dt-exact .source-row p{color:#839776}
.dt-exact .skill-use{color:#859975}
.dt-exact .demo-detail{color:#8b9683}

@keyframes spin{to{transform:rotate(360deg)}
}
@keyframes drawer-in{from{transform:translateX(20px);opacity:.5}
to{transform:translateX(0);opacity:1}
}
@keyframes toast-in{from{transform:translateY(8px);opacity:0}
to{transform:translateY(0);opacity:1}
}

@media(min-width:1650px){
.dt-exact .body-grid{grid-template-columns:minmax(480px,1fr) minmax(440px,.83fr)}
.dt-exact .conversation-scroll{padding-left:39px;padding-right:39px}
.dt-exact .conversation-heading{padding-left:39px;padding-right:39px}
.dt-exact .composer-area{padding-left:37px;padding-right:37px}
.dt-exact .result-head{padding-left:29px;padding-right:29px}
.dt-exact .result-scroll{padding-left:29px;padding-right:29px}
.dt-exact .message{font-size:13px}
.dt-exact .knowledge-card h3{font-size:13px}
.dt-exact .knowledge-card p{font-size:11px}
.dt-exact .knowledge-card{padding:17px}
.dt-exact .skill-cover h3{font-size:21px}
.dt-exact .skill-cover p{font-size:11px}
.dt-exact .capability-item{font-size:11px}
.dt-exact .work-first strong{font-size:12px}
}

@media(max-width:1180px){
.dt-exact{grid-template-columns:162px minmax(0,1fr)}
.dt-exact .sidebar{padding-left:11px;padding-right:11px}
.dt-exact .brand{font-size:19px;gap:6px}
.dt-exact .brand .logo{width:28px;height:24px}
.dt-exact .topbar{padding:0 21px}
.dt-exact .work-area{padding:12px 20px}
.dt-exact .body-grid{grid-template-columns:minmax(320px,1fr) minmax(320px,.97fr)}
.dt-exact .conversation-heading{padding:18px 21px 4px}
.dt-exact .conversation-scroll{padding-left:21px;padding-right:21px}
.dt-exact .composer-area{padding:8px 19px 16px}
.dt-exact .result-head{padding:19px 18px 0}
.dt-exact .result-scroll{padding:17px 18px}
.dt-exact .result-tabs{gap:18px}
.dt-exact .knowledge-card{padding:13px}
.dt-exact .skill-body{padding:15px}
.dt-exact .skill-cover{padding:20px 15px 17px}
.dt-exact .skill-actions{gap:5px}
.dt-exact .button{padding:8px 9px;font-size:9px}
.dt-exact .work-first .label{display:none}
.dt-exact .work-second .activity-age{display:none}
.dt-exact .top-actions{gap:11px}
.dt-exact .message.user{margin-left:25px}
.dt-exact .knowledge-tools .filter{padding:5px 7px}
}

@media(max-width:930px){
.dt-exact{grid-template-columns:142px minmax(0,1fr)}
.dt-exact .brand{font-size:17px;padding-left:4px}
.dt-exact .brand .logo{width:23px;height:21px}
.dt-exact .sidebar{padding-top:26px}
.dt-exact .matter{font-size:11px;padding:11px 8px;gap:6px}
.dt-exact .side-bottom{padding-left:3px;padding-right:3px}
.dt-exact .side-bottom .workspace-name{display:none}
.dt-exact .body-grid{grid-template-columns:minmax(290px,1fr) minmax(290px,.95fr)}
.dt-exact .title-row h1{font-size:16px}
.dt-exact .topbar{height:72px;padding:0 18px}
.dt-exact .top-source{font-size:10px}
.dt-exact .work-area{padding:10px 17px}
.dt-exact .work-strip{gap:7px;padding:9px}
.dt-exact .work-first strong{font-size:10px}
.dt-exact .work-actions{gap:6px}
.dt-exact .work-second{font-size:9px}
.dt-exact .mini-progress{width:40px}
.dt-exact .work-link{font-size:9px}
.dt-exact .result-tabs{gap:13px}
.dt-exact .result-tab{font-size:11px}
.dt-exact .conversation-scroll{padding-left:18px;padding-right:18px}
.dt-exact .assistant-body{padding-left:28px}
.dt-exact .message{font-size:11px}
.dt-exact .message.user{margin-left:15px}
.dt-exact .conversation-heading{padding-left:18px;padding-right:18px}
.dt-exact .composer-area{padding-left:16px;padding-right:16px}
.dt-exact .result-head{padding-left:15px;padding-right:15px}
.dt-exact .result-scroll{padding-left:15px;padding-right:15px}
.dt-exact .skill-actions{flex-wrap:wrap}
.dt-exact .skill-actions .button{font-size:9px}
.dt-exact .skill-cover h3{font-size:17px}
.dt-exact .knowledge-card h3{font-size:11px}
.dt-exact .meta-left{gap:7px}
}

@media(max-width:760px){
.dt-exact{grid-template-columns:minmax(0,1fr)}
.dt-exact .sidebar{display:none}
.dt-exact .demo-bar{padding:0 13px;font-size:9px;height:32px}
.dt-exact .demo-bar .demo-detail{display:none}
.dt-exact{height:calc(100dvh - 32px)}
.dt-exact .topbar{height:68px;padding:0 17px}
.dt-exact .title-stack .eyebrow{font-size:8px}
.dt-exact .title-row h1{font-size:16px}
.dt-exact .top-actions{gap:8px}
.dt-exact .work-area{padding:10px 14px}
.dt-exact .work-strip{min-height:57px}
.dt-exact .work-first strong{font-size:11px}
.dt-exact .work-second{font-size:9px}
.dt-exact .work-actions{gap:8px}
.dt-exact .work-link{font-size:9px}
.dt-exact .mini-progress{width:48px}
.dt-exact .mobile-switch{display:flex;flex:none;align-items:center;justify-content:center;background:#fff;border-bottom:1px solid #e4ebdc;gap:32px;height:39px}
.dt-exact .mobile-switch button{border:0;background:transparent;font-size:11px;color:#a0af91;height:39px;position:relative;padding:0 5px}
.dt-exact .mobile-switch button.active{color:#557847}
.dt-exact .mobile-switch button.active:after{content:"";position:absolute;bottom:0;left:0;right:0;height:2px;background:#6d8d5a}
.dt-exact .mobile-switch .count{font-size:8px;padding:1px 4px;border-radius:3px;background:#edf2e7;margin-left:5px}
.dt-exact .body-grid{display:flex;border-top:0;min-height:0}
.dt-exact .conversation-panel,.dt-exact .result-panel{width:100%;flex:1}
.dt-exact .result-panel{display:none;border-left:0}
.dt-exact .body-grid.show-results .conversation-panel{display:none}
.dt-exact .body-grid.show-results .result-panel{display:flex}
.dt-exact .conversation-heading{padding:17px 21px 2px}
.dt-exact .conversation-scroll{padding:18px 22px 10px}
.dt-exact .message{font-size:12px}
.dt-exact .message.user{margin-left:40px}
.dt-exact .composer-area{padding:9px 18px 17px}
.dt-exact .result-head{padding:18px 21px 0}
.dt-exact .result-scroll{padding:17px 21px}
.dt-exact .result-tab{font-size:12px}
.dt-exact .result-tabs{gap:27px}
.dt-exact .knowledge-card{padding:16px}
.dt-exact .knowledge-card h3{font-size:13px}
.dt-exact .knowledge-card p{font-size:11px}
.dt-exact .card-meta{font-size:10px}
.dt-exact .result-bottom{padding-left:21px}
.dt-exact .skill-cover{padding:24px}
.dt-exact .skill-cover h3{font-size:22px}
.dt-exact .skill-body{padding:20px 24px}
.dt-exact .skill-actions .button{font-size:11px;padding:9px 12px}
.dt-exact .skill-cover p{font-size:11px}
.dt-exact .capability-item{font-size:11px}
.dt-exact .popover{position:fixed;right:14px;top:91px;width:min(330px,calc(100vw - 28px))}
.dt-exact .drawer{width:100vw}
.dt-exact .drawer-head{padding:0 21px;height:69px}
.dt-exact .drawer-body{padding:22px 21px}
.dt-exact .drawer-footer{padding:14px 21px}
.dt-exact .reader-title{font-size:22px}
.dt-exact .reader-summary{font-size:12px}
.dt-exact .toast-region{right:13px;bottom:15px;left:13px}
.dt-exact .toast{max-width:100%;font-size:10px}
.dt-exact .demo-bar select{font-size:9px;max-width:123px}
}

@media(max-width:390px){
.dt-exact .work-actions{gap:4px}
.dt-exact .work-link{display:none}
.dt-exact .progress-fraction{font-size:9px}
.dt-exact .work-first strong{font-size:10px}
.dt-exact .top-actions{gap:4px}
.dt-exact .top-source{font-size:9px}
.dt-exact .title-row h1{font-size:15px}
.dt-exact .reader-use{flex-direction:column;align-items:flex-start;gap:10px}
.dt-exact .skill-actions .button{font-size:10px}
.dt-exact .card-meta{font-size:9px}
.dt-exact .add-source-grid{grid-template-columns:1fr}
}

@media(prefers-reduced-motion:reduce){
.dt-exact *,.dt-exact *:before,.dt-exact *:after{animation:none!important;transition:none!important;scroll-behavior:auto!important}
}

 
/* Outcomes own the workspace. Conversation is a collapsible companion. */
.dt-exact .title-stack{min-width:0}
.dt-exact .chat-toggle{display:flex;align-items:center;gap:6px;background:transparent;border:1px solid #e1e8d8;border-radius:7px;padding:6px 9px;color:#869b75;font-size:10px;white-space:nowrap}
.dt-exact .chat-toggle .icon{width:14px;height:14px}
.dt-exact .chat-toggle[aria-pressed="true"]{background:#edf3e6;border-color:#dce6d0;color:#658555}
.dt-exact .top-actions{gap:12px}
.dt-exact .mobile-switch{display:none!important}
.dt-exact .body-grid{position:relative;display:grid;grid-template-columns:minmax(0,1fr) 300px;min-height:0}
.dt-exact .result-panel{grid-column:1;grid-row:1;order:0;border-left:0;border-right:1px solid #e4eadc;background:#f9fbf5;container-type:inline-size}
.dt-exact .conversation-panel{grid-column:2;grid-row:1;order:1;width:auto;min-width:0;background:#fff}
.dt-exact .body-grid.chat-collapsed{grid-template-columns:minmax(0,1fr)}
.dt-exact .body-grid.chat-collapsed .conversation-panel{display:none}
.dt-exact .result-head{padding:23px 29px 0}
.dt-exact .result-title{margin-bottom:8px}
.dt-exact .result-title h2{font-size:16px;font-weight:550}
.dt-exact .result-title span{font-size:10px}
.dt-exact .result-tabs{gap:29px}
.dt-exact .result-tab{font-size:13px;padding-bottom:13px}
.dt-exact .result-tab .icon{width:17px;height:17px}
.dt-exact .result-count{font-size:10px}
.dt-exact .result-scroll{padding:22px 29px 25px}
.dt-exact .knowledge-tools{margin-bottom:17px}
.dt-exact .filter{font-size:10px;padding:6px 10px}
.dt-exact .knowledge-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.dt-exact .knowledge-card{padding:18px 18px 15px;min-height:165px}
.dt-exact .knowledge-card h3{font-size:14px;margin-top:2px;line-height:1.65}
.dt-exact .knowledge-card p{font-size:11px;line-height:1.9;margin-bottom:18px;color:#7d8f70}
.dt-exact .card-top{margin-bottom:13px}
.dt-exact .tag{font-size:9px}
.dt-exact .card-meta{font-size:10px}
.dt-exact .result-bottom{padding:11px 29px 13px}
.dt-exact .skill-card{display:grid;grid-template-columns:minmax(215px,.8fr) minmax(270px,1fr)}
.dt-exact .skill-cover{padding:29px 25px;border-bottom:0;border-right:1px solid #e1e9d6;display:flex;flex-direction:column;align-items:flex-start}
.dt-exact .skill-cover .cover-icon{margin-top:7px;margin-bottom:29px;width:46px;height:52px}
.dt-exact .skill-cover h3{font-size:24px;line-height:1.65;margin-bottom:16px;max-width:12em}
.dt-exact .skill-cover p{font-size:12px;line-height:2;max-width:25em}
.dt-exact .skill-cover .version-tag{top:29px;right:23px;font-size:9px}
.dt-exact .skill-body{padding:24px 25px}
.dt-exact .skill-state{margin-bottom:22px}
.dt-exact .capability-item{font-size:11px;line-height:1.9}
.dt-exact .capability-list{gap:10px;margin-bottom:22px}
.dt-exact .skill-use{font-size:11px;line-height:1.9;padding:14px}
.dt-exact .skill-actions .button{font-size:11px;padding:9px 12px}
.dt-exact .skill-validation{font-size:10px;margin:20px 0}
.dt-exact .skill-linked{padding-top:18px;font-size:10px}
.dt-exact .skill-linked b{font-size:11px}
.dt-exact .conversation-heading{padding:18px 17px 4px;font-size:11px}
.dt-exact .conversation-heading .conversation-label{font-size:11px;color:#6f855f;font-weight:500}
.dt-exact .conversation-scroll{padding:17px 17px 12px}
.dt-exact .date-line{font-size:8px;margin-bottom:20px}
.dt-exact .message{font-size:11px;line-height:1.95;margin-bottom:24px}
.dt-exact .message.user{margin-left:15px;padding:11px 12px}
.dt-exact .assistant-head{font-size:9px;gap:6px}
.dt-exact .assistant-head .logo{width:20px;height:18px}
.dt-exact .assistant-body{padding-left:25px}
.dt-exact .message-time{padding-left:25px;font-size:8px}
.dt-exact .composer-area{padding:8px 13px 15px}
.dt-exact .composer{padding:11px}
.dt-exact .composer textarea{font-size:11px;min-height:55px}
.dt-exact .attach-button{font-size:9px}
.dt-exact .attach-button .icon{width:13px;height:13px}
.dt-exact .composer-foot{gap:5px}
.dt-exact .update-inline{padding:11px 10px}
.dt-exact .update-inline .inline-title{font-size:10px}
.dt-exact .update-inline p{font-size:9px}
.dt-exact .inline-link{font-size:10px}
.dt-exact .work-area{padding-bottom:14px}
.dt-exact .result-scroll .empty{grid-column:1/-1}
.dt-exact .new-start{padding:27px 20px}
.dt-exact .new-start h2{font-size:20px}
.dt-exact .new-start p{font-size:11px}
.dt-exact .new-start .logo{width:28px;height:23px}

@container (max-width:680px){
.dt-exact .knowledge-list{grid-template-columns:minmax(0,1fr)}
.dt-exact .skill-card{grid-template-columns:minmax(0,1fr)}
.dt-exact .skill-cover{border-right:0;border-bottom:1px solid #e1e9d6;padding:24px}
.dt-exact .skill-cover h3{max-width:none;font-size:23px}
.dt-exact .skill-cover .cover-icon{margin-bottom:17px}
.dt-exact .skill-body{padding:22px 24px}
.dt-exact .skill-actions{flex-wrap:nowrap}
}

@media(min-width:1650px){
.dt-exact .body-grid{grid-template-columns:minmax(0,1fr) 330px}
.dt-exact .result-head{padding:26px 36px 0}
.dt-exact .result-scroll{padding:23px 36px 27px}
.dt-exact .knowledge-card h3{font-size:15px}
.dt-exact .knowledge-card p{font-size:12px}
.dt-exact .knowledge-card{min-height:180px;padding:20px}
.dt-exact .skill-cover h3{font-size:27px}
.dt-exact .capability-item{font-size:12px}
.dt-exact .skill-cover p{font-size:12px}
.dt-exact .conversation-scroll{padding:18px 20px}
.dt-exact .composer-area{padding:8px 16px 18px}
}

@media(max-width:1180px) and (min-width:1101px){
.dt-exact .body-grid{grid-template-columns:minmax(0,1fr) 270px}
.dt-exact .result-head{padding:20px 23px 0}
.dt-exact .result-scroll{padding:19px 23px}
.dt-exact .conversation-scroll{padding:16px 14px}
.dt-exact .composer-area{padding:8px 10px 15px}
.dt-exact .top-actions{gap:9px}
}

@media(max-width:1100px){
.dt-exact .body-grid,.dt-exact .body-grid.chat-collapsed{display:block}
.dt-exact .result-panel{display:flex!important;position:relative;width:100%;height:100%;border-right:0}
.dt-exact .conversation-panel,.dt-exact .body-grid.show-results .conversation-panel{display:none;position:absolute;z-index:25;right:0;top:0;bottom:0;height:100%;width:min(350px,100%);box-shadow:-12px 0 45px #2942241c;border-left:1px solid #dce7d2}
.dt-exact .body-grid.chat-open .conversation-panel{display:flex}
.dt-exact .result-head{padding:22px 26px 0}
.dt-exact .result-scroll{padding:21px 26px}
.dt-exact .knowledge-card{min-height:160px}
.dt-exact .top-actions{gap:9px}
.dt-exact .result-bottom{padding-left:26px}
}

@media(max-width:760px){
.dt-exact .body-grid{display:block}
.dt-exact .result-panel{display:flex}
.dt-exact .result-head{padding:19px 20px 0}
.dt-exact .result-title{margin-bottom:8px}
.dt-exact .result-title h2{font-size:14px}
.dt-exact .result-tabs{gap:25px}
.dt-exact .result-tab{font-size:12px}
.dt-exact .result-scroll{padding:18px 20px}
.dt-exact .knowledge-list{grid-template-columns:minmax(0,1fr);gap:11px}
.dt-exact .knowledge-card{padding:17px;min-height:0}
.dt-exact .knowledge-card h3{font-size:13px}
.dt-exact .knowledge-card p{font-size:11px;margin-bottom:15px}
.dt-exact .conversation-panel,.dt-exact .body-grid.show-results .conversation-panel{width:min(350px,100%);box-shadow:-10px 0 55px #29422430}
.dt-exact .conversation-scroll{padding:17px 20px}
.dt-exact .message{font-size:12px}
.dt-exact .conversation-heading{padding:17px 20px 4px}
.dt-exact .composer-area{padding:8px 16px 15px}
.dt-exact .composer textarea{font-size:12px}
.dt-exact .top-actions{gap:5px}
.dt-exact .chat-toggle{padding:6px;border-radius:6px}
.dt-exact .chat-toggle .icon{width:16px;height:16px}
.dt-exact .title-stack{max-width:calc(100vw - 170px)}
.dt-exact .title-row h1{max-width:100%}
.dt-exact .work-area{padding:10px 14px}
.dt-exact .skill-cover h3{font-size:23px}
.dt-exact .result-bottom{padding-left:20px}
}
.dt-exact .view-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px}
.dt-exact .view-bar .view-label{font-size:11px;color:#7e916f}
.dt-exact .view-switch{display:flex;gap:3px;padding:3px;background:#edf2e7;border-radius:8px}
.dt-exact .view-switch button{border:0;background:transparent;border-radius:5px;padding:6px 12px;color:#7b8c6e;font-size:11px}
.dt-exact .view-switch button[aria-pressed=true]{background:#fff;color:#426033;box-shadow:0 1px 4px #203b1c10}
.dt-exact .knowledge-wrap{position:relative;min-width:0}
.dt-exact .knowledge-wrap .knowledge-card{width:100%;height:100%;padding-bottom:50px}
/* Keep card actions in flow so the footer adds only its own height and spacing. */
.dt-exact .knowledge-wrap[data-knowledge-lifecycle="active"]{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-rows:1fr auto;row-gap:8px;padding-bottom:8px;border:1px solid #e3e9dc;background:#fff}
.dt-exact .knowledge-wrap[data-knowledge-lifecycle="active"]:hover{border-color:#b3c6a3}
.dt-exact .knowledge-wrap[data-knowledge-lifecycle="active"]>.knowledge-card{grid-area:1/1/2/-1;display:flex;flex-direction:column;height:auto;min-height:0;padding-bottom:0;border:0;background:transparent;box-shadow:none}
.dt-exact .knowledge-wrap[data-knowledge-lifecycle="active"] .card-meta{margin-top:auto}
.dt-exact .knowledge-wrap[data-knowledge-lifecycle="active"]>:is(.quick-use,.quick-verify){grid-row:2;position:static;display:inline-flex;align-items:center;height:24px;min-height:24px;margin:0}
.dt-exact .knowledge-wrap[data-knowledge-lifecycle="active"]>.quick-use{grid-column:1;justify-self:start;margin-left:8px}
.dt-exact .knowledge-wrap[data-knowledge-lifecycle="active"]>.quick-verify{grid-column:2;margin-right:12px}
.dt-exact .knowledge-wrap>:is(.quick-use,.quick-verify){position:absolute;bottom:8px;box-sizing:border-box;height:24px;margin:0;align-items:center}
.dt-exact .quick-verify{right:15px;border:0;background:#edf4e6;color:#5d7d49;border-radius:5px}
.dt-exact .knowledge-wrap .card-arrow{display:none}
.dt-exact .graph-stage{position:relative;overflow:auto;border-radius:12px;background:radial-gradient(#dce6d3 .8px,transparent .8px);background-size:18px 18px;min-height:450px}
.dt-exact .relation-canvas{position:relative;width:700px;height:490px;margin:auto}
.dt-exact .relation-lines{position:absolute;inset:0;width:700px;height:490px;pointer-events:none}
.dt-exact .relation-lines path{stroke:#b9cbb0;stroke-width:1.4;fill:none;marker-end:url(#rel-arrow)}
.dt-exact .relation-lines .uncertain{stroke:#b79c66;stroke-dasharray:4 4}
.dt-exact .graph-node{position:absolute;width:166px;min-height:57px;background:#fff;border:1px solid #dbe6d3;box-shadow:0 4px 16px #354b2510;border-radius:10px;padding:10px 12px;text-align:left;color:#49613d;font-size:11px;line-height:1.7}
.dt-exact .graph-node strong{display:block;font-weight:550}
.dt-exact .graph-node small{display:block;color:#8a9a7c;font-size:9px}
.dt-exact .graph-node.root{background:#6b8757;color:#fff;border-color:#6b8757;width:182px}
.dt-exact .graph-node.root small{color:#e4edda}
.dt-exact .graph-node.unknown{background:#fffaf0;border-color:#e4d4b1}
.dt-exact .graph-node:hover{box-shadow:0 5px 20px #354b2525}
.dt-exact .graph-edge{position:absolute;background:#f9fbf5;padding:1px 5px;font-size:9px;color:#849777;pointer-events:none}
.dt-exact .graph-caption{display:flex;justify-content:space-between;gap:12px;margin-top:12px;color:#89977e;font-size:10px;line-height:1.8}
.dt-exact .legend-dash{display:inline-block;width:18px;border-top:1px dashed #b79c66;margin-right:5px;vertical-align:middle}
.dt-exact .stepper{display:flex;gap:5px;margin:0 0 25px}
.dt-exact .stepper button{flex:1;text-align:left;border:0;border-bottom:2px solid #e8eddf;padding:8px 2px 12px;background:transparent;color:#9aa68f;font-size:10px}
.dt-exact .stepper button.current{color:#567344;border-color:#6b8757}
.dt-exact .stepper button.done{color:#7c926d}
.dt-exact .stepper b{display:block;font-size:16px;font-weight:500;margin-bottom:4px}
.dt-exact .field-group{margin:19px 0}
.dt-exact .field-group label{display:block;color:#647a56;font-size:11px;margin-bottom:8px}
.dt-exact .field-group select,.dt-exact .field-group input{width:100%;border:1px solid #dfe7d7;background:#fff;padding:11px 12px;border-radius:8px;color:#526a43;font:inherit;font-size:12px}
.dt-exact .field-group textarea{min-height:100px}
.dt-exact .step-actions{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}
.dt-exact .summary-row{display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid #e9eee2;font-size:11px;gap:14px;line-height:1.8}
.dt-exact .summary-row span{color:#89997c}
.dt-exact .validation-question{padding:17px 18px;background:#f3f7ed;border-radius:9px;margin:18px 0;color:#577145;font-size:13px;line-height:1.9}
.dt-exact .result-banner{border-left:3px solid #809c66;background:#f1f6eb;padding:15px 18px;margin:20px 0}
.dt-exact .result-banner strong{font-size:14px;font-weight:550;color:#4e6d3e}
.dt-exact .result-banner p{font-size:11px;line-height:1.9;color:#7c8e6d;margin:6px 0 0}
.dt-exact .validation-case{display:flex;flex-wrap:wrap;gap:6px}
.dt-exact .validation-case button{font-size:10px;border:1px solid #dce5d4;color:#779068;border-radius:7px;padding:7px 10px;background:#fff}
.dt-exact .validation-case button[aria-pressed=true]{background:#eef4e7;border-color:#bdcfac;color:#51713e}
.dt-exact .trial-source{display:flex;gap:9px;align-items:flex-start;margin:11px 0;color:#728366;font-size:11px;line-height:1.8}
.dt-exact .trial-source input{accent-color:#779660;margin-top:4px}
.dt-exact .trial-source small{display:block;color:#96a18d;font-size:10px}
.dt-exact .trial-resource{font-family:ui-monospace,monospace;font-size:10px;color:#748867;background:#f3f6ef;padding:3px 6px;border-radius:4px}
.dt-exact .starter-actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:20px}
.dt-exact .source-only{padding:35px 15px}
.dt-exact .source-only h3{font-size:22px;font-weight:500;color:#61794f;line-height:1.7}
.dt-exact .source-only p{font-size:12px;color:#8a9c7c;line-height:2;max-width:45em}
.dt-exact .empty-goal-note{font-size:10px;color:#9b936f;margin-top:10px}
.dt-exact .trial-placeholder{padding:24px 15px;text-align:center;color:#8c9e7f;font-size:12px}
.dt-exact .graph-note{font-size:10px;color:#8b9c7e}
.dt-exact .drawer-footer .tiny{max-width:42%}
@media(max-width:600px){
.dt-exact .relation-canvas{margin-left:0}
.dt-exact .view-bar{gap:7px}
.dt-exact .view-label{max-width:55%;line-height:1.8}
.dt-exact .graph-stage{min-height:440px}
.dt-exact .stepper button{font-size:9px}
.dt-exact .stepper{gap:3px}
.dt-exact .drawer-footer .tiny{display:none}
.dt-exact .graph-caption{flex-direction:column;gap:3px}
}


/* Outcome-first DT closed-loop workspace prototype. */
.dt-exact .result-title{gap:15px}
.dt-exact .quick-use{left:10px;border:0;color:var(--green)}
.dt-exact .quick-use:not(:disabled):is(:hover,:focus-visible){text-decoration:underline;text-underline-offset:3px}
.dt-exact .quick-use:focus-visible{outline-color:var(--green);outline-offset:2px}
.dt-exact .skill-actions{flex-wrap:wrap}

.dt-exact .skill-iteration{margin-top:18px;padding-top:16px;border-top:1px solid #e1e8d8;display:flex;align-items:center;justify-content:space-between;gap:10px;color:#839771;font-size:10px;line-height:1.9}
.dt-exact .skill-iteration button{font-size:10px}
.dt-exact .loop-overview{display:flex;gap:12px;align-items:flex-start;padding-bottom:21px;border-bottom:1px solid #e7edde}
.dt-exact .loop-emblem{flex-shrink:0;width:42px;height:42px;background:#eef4e7;color:#6c8958;border-radius:12px;display:grid;place-items:center;font-size:24px}
.dt-exact .loop-overview h2{font-size:21px;color:#4e6e40;font-weight:500;margin:0 0 7px;line-height:1.6}
.dt-exact .loop-overview p{font-size:11px;color:#8b9b7e;line-height:1.9;margin:0}
.dt-exact .loop-track{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px;margin:22px 0}
.dt-exact .loop-phase{border:1px solid #e0e8d7;border-radius:8px;padding:12px 9px;text-align:left;background:#fff;color:#8e9f80;position:relative;line-height:1.8;font-size:10px}
.dt-exact .loop-phase span{display:block;font-size:9px;color:#9eab94;margin-bottom:5px}
.dt-exact .loop-phase b{font-size:11px;font-weight:500;display:block}
.dt-exact .loop-phase.done{background:#f6f9f1;color:#698356}
.dt-exact .loop-phase.active{background:#eaf2e1;border-color:#b9cda7;color:#4f703d}
.dt-exact .loop-phase.active:after{content:'';width:5px;height:5px;background:#7c9a64;border-radius:50%;position:absolute;right:9px;top:13px}
.dt-exact .loop-detail{margin-top:23px}
.dt-exact .loop-detail h3{font-size:14px;font-weight:500;color:#5f7b4c;margin:0 0 12px}
.dt-exact .loop-detail p{font-size:11px;line-height:1.95;color:#81936f}
.dt-exact .loop-scope{display:flex;flex-wrap:wrap;gap:6px;margin-top:13px}
.dt-exact .loop-scope span{font-size:10px;color:#7e916d;background:#f2f6ec;border-radius:5px;padding:4px 8px}
.dt-exact .loop-events{margin-top:15px}
.dt-exact .loop-event{display:grid;grid-template-columns:45px minmax(0,1fr);gap:13px;padding:14px 0;border-bottom:1px solid #edf1e7}
.dt-exact .loop-event time{font-size:10px;color:#a0ad95;padding-top:2px}
.dt-exact .loop-event strong{font-size:12px;color:#6b8459;font-weight:500}
.dt-exact .loop-event p{font-size:10px;color:#93a185;line-height:1.9;margin:5px 0 0}
.dt-exact .loop-record-link{border:0;padding:4px 0;margin-top:5px;font-size:10px;color:#688953;background:transparent}
.dt-exact .record-tabs{display:flex;gap:18px;border-bottom:1px solid #e6ecdf;margin-bottom:23px}
.dt-exact .record-tabs button{border:0;border-bottom:2px solid transparent;background:transparent;color:#8da07e;padding:10px 0;font-size:11px}
.dt-exact .record-tabs button[aria-selected=true]{border-color:#7e9c65;color:#557241}
.dt-exact .execution-heading{display:flex;justify-content:space-between;gap:12px;align-items:center;margin-bottom:20px}
.dt-exact .execution-heading h2{font-size:22px;font-weight:500;color:#4f703e;margin:0}
.dt-exact .execution-file{margin:18px 0;padding:17px;background:#f2f7ec;border-radius:9px;display:flex;align-items:center;gap:12px}
.dt-exact .execution-file .icon{width:24px;height:24px;color:#819c6b}
.dt-exact .execution-file b{font-size:13px;color:#587648;font-weight:500;display:block}
.dt-exact .execution-file small{display:block;font-size:10px;color:#8c9c7f;margin-top:5px}
.dt-exact .execution-file button{margin-left:auto}
.dt-exact .execution-path{margin-top:18px;padding-left:15px;border-left:1px solid #dce7d2}
.dt-exact .execution-path div{position:relative;margin-bottom:20px;color:#7f9470;font-size:11px;line-height:1.85}
.dt-exact .execution-path div:before{content:'';position:absolute;left:-19px;top:6px;width:7px;height:7px;background:#a8bf93;border-radius:50%}
.dt-exact .execution-path strong{display:block;font-weight:500;color:#5f7e4d;font-size:12px}
.dt-exact .execution-path small{display:block;font-size:10px;color:#9baa90}
.dt-exact .scope-message{border-left:2px solid #c9b784;background:#fcfaf2;padding:13px 15px;margin:16px 0;color:#9b8e66;font-size:11px;line-height:1.9}
.dt-exact .feedback-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin:18px 0}
.dt-exact .feedback-options label{border:1px solid #dfe7d7;border-radius:8px;padding:12px;display:flex;gap:7px;align-items:flex-start;font-size:11px;color:#789066;line-height:1.8}
.dt-exact .feedback-options input{accent-color:#79985f;margin-top:4px}
.dt-exact .feedback-options label:has(input:checked){background:#f1f6ea;border-color:#b9cda5}
.dt-exact .comparison-cell{display:block;font-size:10px;color:#96a589;margin-top:5px}
.dt-exact .regress-meter{height:5px;border-radius:4px;background:#eef3e8;overflow:hidden;margin:13px 0}
.dt-exact .regress-meter i{display:block;height:100%;background:#91aa7b;width:75%;transition:width .5s}
.dt-exact .safe-review{font-size:10px;color:#8b9d7b;line-height:1.9;margin-top:17px}
.dt-exact .source-mode-badge{display:inline-flex;align-items:center;gap:6px;font-size:10px;color:#738e60;background:#edf4e5;border-radius:5px;padding:5px 8px;margin:16px 0}
.dt-exact .source-progress{padding:26px 0;grid-column:1/-1}
.dt-exact .source-progress h3{color:#607b4d;font-size:23px;font-weight:500;line-height:1.7;margin:12px 0}
.dt-exact .source-progress p{color:#8b9e7c;font-size:12px;line-height:1.95;max-width:48em}
.dt-exact .source-progress .starter-actions{margin:20px 0}
.dt-exact .source-progress .source-checks{color:#7e946c;font-size:11px;line-height:2.4;margin-top:15px}
.dt-exact .source-progress .source-checks span{display:block}
.dt-exact .knowledge-demo-note{grid-column:1/-1;font-size:11px;color:#9c956f;background:#fcfaf2;padding:12px 14px;line-height:1.9}
.dt-exact .use-purpose{display:flex;gap:7px;margin:15px 0;flex-wrap:wrap}
.dt-exact .use-purpose button{border:1px solid #dfe7d6;border-radius:6px;background:#fff;font-size:10px;padding:7px 10px;color:#8a9b7c}
.dt-exact .use-purpose button[aria-pressed=true]{background:#edf4e5;border-color:#bbcea8;color:#617d50}
.dt-exact .asset-footer-actions{display:flex;gap:6px;flex-wrap:wrap}
.dt-exact .asset-footer-actions .button{font-size:10px}
.dt-exact .execution-config{display:grid;grid-template-columns:1fr 1fr;gap:0 18px}
.dt-exact .execution-config .summary-row{font-size:10px}
.dt-exact .source-skill-empty{padding:42px 10px;text-align:center}
.dt-exact .source-skill-empty .icon{width:37px;height:37px;color:#a3b497;margin-bottom:15px}
.dt-exact .source-skill-empty h3{font-size:17px;font-weight:500;color:#6f875e}
.dt-exact .source-skill-empty p{font-size:11px;color:#99a88c;line-height:1.95;max-width:37em;margin:12px auto 20px}
.dt-exact .source-skill-empty button{margin:auto}
.dt-exact .loop-prototype-tag{font-size:10px;color:#a09a76;line-height:1.8;margin-bottom:15px}
.dt-exact .record-empty{font-size:12px;line-height:1.9;color:#90a37f;padding:20px 0}
@media(max-width:600px){
.dt-exact .loop-track{grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
.dt-exact .loop-overview h2{font-size:18px}
.dt-exact .loop-emblem{width:35px;height:35px}
.dt-exact .execution-config{grid-template-columns:1fr}
.dt-exact .feedback-options{grid-template-columns:1fr}
.dt-exact .result-title{flex-wrap:wrap;row-gap:5px}
.dt-exact .execution-file{flex-wrap:wrap}
.dt-exact .execution-file button{margin-left:36px}
.dt-exact .loop-phase{padding:11px}
.dt-exact .loop-phase b{font-size:12px}
.dt-exact .asset-footer-actions{width:100%;justify-content:flex-end}
.dt-exact .graph-caption{font-size:10px}
}


html[data-tacit-surface],html[data-tacit-surface] body{margin:0;padding:0;height:100%;font-family:"PingFang SC","Microsoft YaHei",Arial,sans-serif;font-size:16px;line-height:normal;-webkit-font-smoothing:antialiased}
.dt-shell.dt-exact{height:100dvh;max-width:none;margin:0;padding:0;grid-template-columns:192px minmax(0,1fr);background:#fff;overflow:hidden}
.dt-exact a{text-decoration:none}.dt-exact button,.dt-exact input,.dt-exact textarea{font-family:inherit}.dt-exact .dt-icon{width:18px;height:18px;stroke-width:1.7}.dt-exact .dt-logo{width:33px;height:26px}
.dt-exact .sidebar{overflow:hidden}.dt-exact .brand{margin:0;flex:none}.dt-exact .brand .dt-logo{width:33px;height:26px}.dt-exact .new-case{margin:0;padding:0;flex:none}.dt-exact .new-case .icon{width:15px;height:15px}.dt-exact .dt-nav-label{padding:0;margin:29px 12px 12px;flex:none}.dt-exact .dt-matters{overflow-x:hidden;overflow-y:auto;min-height:0}.dt-exact .matter{flex:none;align-items:center;min-height:43px;margin:0}.dt-exact .matter .name{font-weight:400;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.dt-exact .side-bottom{flex:none}.dt-exact .dt-sidebar-foot{margin-top:auto;line-height:normal}
.dt-exact .topbar{padding:0 28px;margin:0}.dt-exact .dt-title{flex:1}.dt-exact .eyebrow{margin:0 0 5px;line-height:normal}.dt-exact .title-row h1{max-width:100%;line-height:normal}.dt-exact .dt-top-actions{gap:12px}.dt-exact .top-source .icon{width:15px;height:15px}.dt-exact .dt-chat-toggle{min-height:0;line-height:normal}.dt-exact .dt-case-switch{display:none}.dt-exact .dt-topbar .dt-edit-title{width:27px;height:27px}.dt-exact .dt-topbar .plain-icon .icon{width:15px;height:15px}.dt-exact .dt-top-actions .dt-source-count{display:inline}
.dt-exact .work-area{padding:14px 27px;margin:0}.dt-exact .dt-work-card.dt-work-strip{min-height:59px;padding:10px 12px;margin:0;border:1px solid #e2e9db;border-radius:9px;background:#f7f9f3;display:block;box-sizing:border-box}.dt-exact .dt-work-strip-heading{height:15px;margin:0 68px 0 37px}.dt-exact .dt-work-heading{gap:10px;font-size:11px;line-height:15px;overflow:hidden}.dt-exact .dt-work-heading h2{font-size:9px;color:#8c9980;padding:0;border:0;font-weight:400}.dt-exact .dt-work-heading strong{font-size:11px;font-weight:550;color:#263c34}.dt-exact .dt-work-strip .dt-work-dot{position:absolute;left:12px;top:16px;width:26px;height:26px;border:0;box-shadow:none;background:#e8efdf;animation:none;display:grid;place-items:center;margin:0}.dt-exact .dt-work-strip .dt-work-dot::after{content:none}.dt-exact .dt-work-strip .dt-work-dot{color:#8da17d;top:50%;transform:translateY(-50%)}.dt-exact .dt-work-strip-nav{position:absolute;right:12px;top:14px;gap:10px}.dt-exact .dt-work-strip .dt-work-description{font-size:10px;line-height:13px;font-weight:400;color:#8b997f;margin:4px 70px 0 37px;padding:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.dt-exact .dt-work-strip:has(.dt-work-progress-inline) .dt-work-description{display:none}.dt-exact .dt-work-progress-inline{margin:4px 70px 0 37px;font-size:10px;line-height:13px;gap:10px}.dt-exact .dt-work-progress-inline progress{width:70px;max-width:70px;flex:none;height:3px}.dt-exact .dt-work-progress-inline b{font-weight:400}.dt-exact .dt-work-strip .dt-case-control{width:29px;height:29px;min-height:29px;border:1px solid #d9e3cf;background:#fff;color:#7c8b6d}.dt-exact .dt-work-strip .dt-case-control svg{width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:1.5}.dt-exact .dt-work-strip .dt-case-control[data-control-phase=stopped]{width:auto;border:0;background:#315f4e;color:#fff;padding:7px 11px;font-size:11px}.dt-exact .dt-work-detail{font-size:10px;line-height:normal;color:#87977b;padding:3px}
.dt-exact .body-grid{flex:1;margin:0;overflow:hidden}.dt-exact .result-panel{padding:0;margin:0;overflow:hidden;min-height:0;display:flex;flex-direction:column}.dt-exact .result-head{margin:0}.dt-exact .result-title{margin-top:0}.dt-exact .result-title h2{line-height:normal}.dt-exact .result-title .result-update{margin-left:0;margin-right:auto;font-size:9px;color:#a2ad96}.dt-exact .result-tabs{margin:0;overflow:visible}.dt-exact .result-tab{min-height:0;border-radius:0;line-height:normal;border-bottom:0;margin:0;white-space:nowrap}.dt-exact .result-tab[aria-selected=true]{border-bottom:0}.dt-exact .result-tab .icon{width:17px;height:17px}.dt-exact .result-tabs button:hover{background:none}.dt-exact .result-scroll{margin:0;scrollbar-width:thin;scrollbar-color:#cbd4c2 transparent;overscroll-behavior:contain}.dt-exact .dt-output-section{margin:0;padding:0}.dt-exact .view-bar{margin-top:0}.dt-exact .view-switch{padding:3px}.dt-exact .view-switch button{font-weight:400;min-height:0;line-height:normal}.dt-exact .knowledge-tools{padding:0}.dt-exact .filter-row{gap:5px}.dt-exact .filter{min-height:0;line-height:normal;font-weight:400}.dt-exact .search-box{margin-top:0;line-height:normal}.dt-exact .knowledge-list{align-items:stretch}.dt-exact .knowledge-wrap{margin:0;padding:0;border:0;background:none;display:block;min-width:0;border-radius:10px}.dt-exact .knowledge-card{box-sizing:border-box;display:block;min-width:0;box-shadow:none;overflow:hidden}.dt-exact .knowledge-card .card-top{font-size:9px;letter-spacing:normal}.dt-exact .knowledge-card .tag{line-height:1.3;font-size:9px}.dt-exact .knowledge-card h3{font-weight:550;margin-right:18px;letter-spacing:normal}.dt-exact .knowledge-card .dt-knowledge-excerpt{-webkit-line-clamp:2;color:#7d8f70;white-space:normal}.dt-exact .knowledge-card .card-meta{margin:0;padding:0;font-size:10px}.dt-exact .quick-use,.dt-exact .quick-verify{min-height:0;font-weight:400;line-height:normal}.dt-exact .quick-verify:hover{background:#e7efde}.dt-exact .result-bottom{margin:0;flex:none}.dt-exact .result-bottom button,.dt-exact .result-bottom a{font-size:inherit;color:inherit;margin:0;line-height:normal}
.dt-exact .conversation-panel{padding:0;margin:0;overflow:hidden;grid-column:2;grid-row:1}.dt-exact .conversation-heading{height:auto;min-height:0;border:0;flex:none;margin:0}.dt-exact .conversation-heading .conversation-label{font-weight:500;font-size:11px}.dt-exact .conversation-heading .plain-icon{width:27px;height:27px;min-height:0;padding:6px;border:0;color:#9da895;background:none}.dt-exact .dt-conversation{min-height:0;flex:1}.dt-exact .conversation-scroll{padding:17px 17px 12px;overflow:auto;scrollbar-width:thin;scrollbar-color:#cbd4c2 transparent}.dt-exact .message{border:0;border-radius:0;background:none;margin-top:0;max-width:100%;padding:0}.dt-exact .message.user{padding:0;background:none}.dt-exact .dt-message-bubble{background:#f0f4e9;border:0;border-radius:12px 12px 3px 12px;padding:11px 12px}.dt-exact .message p{font-size:11px;line-height:1.95;color:#65715b}.dt-exact .message.user p{color:#536248}.dt-exact .assistant-head{font-size:9px;margin:0 0 9px;color:#597449}.dt-exact .assistant-head b{font-weight:550}.dt-exact .assistant-head .dt-logo{width:20px;height:18px}.dt-exact .assistant-body{padding-left:25px}.dt-exact .message-time{font-size:8px;color:#b3bba9;text-align:left;padding-left:25px;margin-top:7px}.dt-exact .message.user .message-time{text-align:right;padding:0}.dt-exact .composer-area{margin:0}.dt-exact .composer{margin:0;padding:11px;border-radius:12px;box-shadow:0 4px 15px #455e2504;background:#fbfcf8}.dt-exact .composer textarea[name=message]{font-size:11px;line-height:1.7;min-height:55px;resize:none;padding:0;margin:0;color:#475e40}.dt-exact .dt-composer-foot{display:none}.dt-exact .dt-composer-tools{margin-top:7px}.dt-exact .dt-composer-tools>details>summary{font-size:9px;padding:4px 1px}.dt-exact .dt-composer-tools>details>summary .icon{width:13px;height:13px}.dt-exact .dt-send{width:30px;height:30px;min-height:30px;border-radius:8px}.dt-exact .dt-send .icon{width:15px;height:15px}
.dt-exact .skill-card{display:grid;margin:0 0 14px;padding:0;box-shadow:none;grid-template-columns:minmax(215px,.8fr) minmax(270px,1fr)}.dt-exact .skill-cover{position:relative;min-width:0;background:linear-gradient(140deg,#f4f7ed,#edf3e6)}.dt-exact .skill-cover .dt-skill-symbol{display:grid;margin-top:7px;margin-bottom:29px}.dt-exact .skill-cover .dt-skill-symbol .icon{width:22px;height:22px}.dt-exact .skill-cover .version-tag{position:absolute;line-height:normal;letter-spacing:normal}.dt-exact .skill-cover h3{font-size:24px;margin:0 0 16px;line-height:1.65;color:#3e6041}.dt-exact .skill-cover>p{font-size:12px;line-height:2;color:#899b79;white-space:normal;margin:0}.dt-exact .skill-body{display:block;padding:24px 25px}.dt-exact .mini-label{font-size:9px;font-weight:400;margin:0 0 11px;color:#a3ad98}.dt-exact .dt-skill-capabilities{margin:0 0 22px;display:grid;gap:10px}.dt-exact .dt-skill-capabilities li{margin:0;line-height:1.9;font-size:11px;color:#738666;padding-left:24px}.dt-exact .dt-skill-capabilities li:before{content:'◇';font-size:10px;width:16px;height:16px;border-radius:4px;background:#f3f6ee;color:#a5b498;text-align:center;top:2px}.dt-exact .dt-skill-step-count{display:none}.dt-exact .dt-result-scope{border:0;font-size:11px;line-height:1.9;padding:14px;background:#f8faf5;border-radius:7px;color:#96a28a;margin:0 0 20px}.dt-exact .dt-result-scope b{font-weight:500;color:#718765}.dt-exact .skill-actions{margin:0;display:flex;gap:7px;flex-wrap:wrap}.dt-exact .skill-actions .button{font-size:11px;padding:9px 12px;min-height:0}.dt-exact .skill-actions .dt-icon-button{width:auto;height:auto;min-height:0}.dt-exact .dt-result-footer{background:none;border-top:1px solid #e1e8d8;border-radius:0;margin:18px 0 0;padding:16px 0 0;font-size:10px;color:#839771}.dt-exact .dt-result-footer a{font-size:10px}.dt-exact .dt-drawer{width:min(690px,92vw);background:#fff}.dt-exact .dt-drawer-header{height:75px;padding:0 26px}.dt-exact .dt-drawer-header h2{font-size:15px;font-weight:550;color:#46643e}.dt-exact .dt-drawer-content{padding:26px;background:#fff}
.dt-exact .dt-reference-graph{margin:0;padding:0;background:none;border:0}.dt-exact .dt-reference-graph .wg-explorer{margin-top:0}.dt-exact .dt-reference-graph .wg-inspector{display:none}.dt-exact .dt-matter-details{display:none}.dt-exact .dt-output-empty{border:0;background:none}
@container(max-width:680px){.dt-exact .skill-card{grid-template-columns:minmax(0,1fr)}.dt-exact .skill-cover{padding:24px;border-right:0;border-bottom:1px solid #e1e9d6}.dt-exact .skill-cover h3{font-size:23px}.dt-exact .skill-cover .dt-skill-symbol{margin-bottom:17px}.dt-exact .skill-body{padding:22px 24px}}
@media(max-width:1100px){.dt-shell.dt-exact{grid-template-columns:192px minmax(0,1fr)}.dt-exact .body-grid,.dt-exact .body-grid.dt-chat-collapsed{display:block}.dt-exact .body-grid>.conversation-panel{grid-column:auto;grid-row:auto;padding:0}.dt-exact .body-grid.dt-chat-open>.conversation-panel{display:flex;right:0;top:0;bottom:0;width:min(350px,100%);max-width:100%;z-index:25}.dt-exact .result-panel{width:100%;height:100%;display:flex}.dt-exact .dt-top-actions{gap:9px}}
@media(max-width:760px){.dt-shell.dt-exact{grid-template-columns:minmax(0,1fr)}.dt-exact .sidebar{display:none}.dt-exact .dt-case-switch{display:block}.dt-exact .topbar{padding:0 16px}.dt-exact .dt-top-actions{gap:5px}.dt-exact .title-row h1{max-width:100%}.dt-exact .dt-title{max-width:calc(100vw - 170px)}.dt-exact .dt-chat-toggle{padding:6px}.dt-exact .dt-chat-toggle .icon{width:16px;height:16px}.dt-exact .dt-work-strip-heading{margin-right:62px}.dt-exact .work-area{padding:10px 14px}.dt-exact .conversation-scroll{padding:17px 20px}.dt-exact .message p{font-size:12px}.dt-exact .composer textarea[name=message]{font-size:12px}.dt-exact .result-bottom{font-size:9px}}
@media(prefers-reduced-motion:reduce){.dt-exact .dt-work-strip .dt-work-spinner{animation:none}}


/* Neutralize legacy selectors that out-rank the reference layout. */
html[data-tacit-embedded] .dt-shell.dt-exact{grid-template-columns:192px minmax(0,1fr)}
.dt-exact #delegation-results{margin-top:0}
.dt-exact .dt-output-tools{display:block;margin:0;padding:0}
.dt-exact .knowledge-tools{width:100%}
.dt-exact .result-bottom>a{display:inline-flex;align-items:center;gap:6px}
@media(max-width:760px){html[data-tacit-embedded] .dt-shell.dt-exact{grid-template-columns:minmax(0,1fr)}}

.dt-exact .dt-reference-graph .wg-modes,.dt-exact .dt-reference-graph .wg-help,.dt-exact .dt-reference-graph>article>h2,.dt-exact .dt-reference-graph>article>p{display:none}
.dt-exact .dt-reference-graph>article{padding:0;margin:0;border:0;background:none}
.dt-exact .dt-result-navigation{display:flex;align-items:center;justify-content:space-between;gap:16px;border-bottom:1px solid #e0e7d9}
.dt-exact .dt-result-navigation .result-tabs{border-bottom:0;align-self:stretch;min-width:0;flex:1;overflow-x:auto;scrollbar-width:none}
.dt-exact .dt-result-views{display:flex;flex:none;align-self:center;margin-bottom:10px}
.dt-exact .dt-result-views .view-switch{margin:0;white-space:nowrap}
@container(max-width:480px){.dt-exact .dt-result-navigation{gap:8px}.dt-exact .dt-result-navigation .result-tabs{gap:12px}.dt-exact .dt-result-navigation .result-tab{font-size:11px;gap:4px}.dt-exact .dt-result-navigation .result-tab .icon{width:14px;height:14px}.dt-exact .dt-result-views .view-switch button{font-size:11px;padding:6px 9px}}
.dt-exact .dt-reference-graph .wg-toolbar{display:flex;justify-content:flex-end;padding:10px 12px;gap:8px;background:#f7f9f3}
.dt-exact .dt-reference-graph .wg-search{display:flex;align-items:center;gap:8px;padding:10px 12px;background:#f7f9f3;border-bottom:1px solid var(--line)}
.dt-exact .dt-reference-graph .wg-search label{margin:0;gap:8px}
.dt-exact .dt-reference-graph .wg-search input{width:180px;max-width:100%;background:#fff}
.dt-exact .dt-reference-graph .wg-search [data-work-count]{font-size:11px;color:var(--muted);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dt-exact .dt-reference-graph .wg-search .wg-controls{margin-left:auto;flex:none;flex-wrap:nowrap}
.dt-exact .dt-reference-graph .wg-search a[data-work-zoom]{width:32px;padding:0;font-size:12px}
.dt-exact .dt-reference-graph .wg-search output{font-size:12px;color:var(--muted);min-width:40px;text-align:center}
.dt-exact .dt-output-section:not([hidden]):has(>.dt-reference-graph:not([hidden]) .wg-explorer){height:100%;display:flex;flex-direction:column}
.dt-exact :is(.dt-reference-graph:not([hidden]):has(.wg-explorer),.dt-reference-graph>article:has(.wg-explorer),.dt-reference-graph :is(.wg-explorer,.wg-body,.wg-surface)){display:flex;flex-direction:column;flex:1;min-height:0}
.dt-exact .dt-reference-graph .wg-body{min-height:min(120px,20dvh)}
.dt-exact .dt-reference-graph :is(.wg-viewport,.wg-list){flex:1;height:auto;min-height:0;overscroll-behavior-y:auto}
.dt-exact .result-panel:has(.wg-explorer.is-expanded){container-type:normal}
.dt-exact .dt-reference-graph .wg-explorer.is-expanded{display:flex;position:fixed;inset:16px;z-index:50;background:#f9fbf5;margin:0}
.dt-exact .dt-reference-graph .wg-explorer.is-expanded .wg-body{display:flex;flex:1;min-height:0}
.dt-exact .dt-reference-graph .wg-explorer.is-expanded .wg-surface{flex:1;min-width:0;min-height:0}
.dt-exact .dt-reference-graph .wg-explorer.is-expanded .wg-viewport{height:100%;min-height:0}

.dt-exact .dt-reference-graph .wg-viewport{border-radius:12px;background:radial-gradient(#dce6d3 .8px,transparent .8px);background-size:18px 18px}
.dt-exact .dt-reference-graph .wg-node rect{fill:#fff;stroke:#dbe6d3}

.dt-exact .result-scroll,.dt-exact .conversation-scroll{scrollbar-width:auto;scrollbar-color:auto}
.dt-exact .dt-top-actions>:is(.dt-chat-toggle,.dt-sources-link),.dt-exact .dt-top-actions>.dt-notification-center>summary{color:#4d6b53}
.dt-exact .dt-top-actions>:is(.dt-chat-toggle,.dt-sources-link){height:31px;min-height:31px;min-width:31px;align-items:center;justify-content:center;margin-block:0;border:0;border-radius:7px;box-shadow:none}
.dt-exact .dt-top-actions>.dt-chat-toggle{width:31px;padding:0}
.dt-exact .dt-top-actions>.dt-sources-link{padding:0 8px;gap:5px;font-size:12px;line-height:1;font-variant-numeric:tabular-nums}
.dt-exact .dt-top-actions>.dt-sources-link:hover{background:#e7eee1;text-decoration:none}
.dt-exact .dt-top-actions>:is(.dt-chat-toggle,.dt-sources-link)>.dt-icon{width:18px;height:18px;flex:none}
.dt-exact .dt-notification-center>summary{width:31px;height:31px;border-radius:7px}
.dt-exact .dt-notification-center [data-tacit-notification-badge]:not([hidden]){top:5px;right:5px;width:5px;min-width:5px;height:5px;padding:0;border:1px solid white;border-radius:50%;background:#b79c62;color:transparent;font-size:0;line-height:0}
.dt-exact .dt-notification-center>section{position:absolute;top:42px;right:-10px;width:min(330px,calc(100vw - 40px));max-height:65dvh;padding:16px;border:1px solid #dfe6d9;border-radius:13px;background:#fff;box-shadow:0 17px 60px #1f3f2524;z-index:30}

.dt-exact .new-start{padding:27px 20px;background:#fff;text-align:left}
.dt-exact .new-start-inner{max-width:430px;width:100%;text-align:left}
.dt-exact .new-start-inner>.dt-logo{width:28px;height:23px;margin-bottom:23px}
.dt-exact .new-start h2{font-size:20px;font-weight:500;letter-spacing:-.4px;color:#597449;margin:0 0 12px}
.dt-exact .new-start p{font-size:11px;color:#a3b192;line-height:1.9;margin:0 0 25px}

.dt-exact .matter>.dt-icon{width:12px;height:12px;margin:0;color:#84957d}

@media(max-width:760px){.dt-exact .dt-work-card.dt-work-strip{min-height:57px}.dt-exact .dt-work-strip .dt-work-detail{font-size:9px}.dt-exact .dt-work-strip .dt-work-description{font-size:9px}}
.dt-exact .dt-work-strip>.dt-work-revalidation-link{display:block;width:fit-content;margin:3px 0 0 37px;color:#49634e;font-size:11px;line-height:13px}
.dt-exact .dt-work-strip .dt-work-description[data-tacit-review-dispatch-guide]{white-space:normal;display:block}

main.dt-shell.dt-exact:has(#skill-graph){padding:0;max-width:none}

.dt-exact .side-settings{min-height:0;line-height:normal;width:auto;margin:0;box-shadow:none}

.dt-exact .side-settings:hover{background:transparent;color:#8d9982}

.dt-exact #delegation-continuation form>button[type=submit],.dt-exact #delegation-continuation form>button[type=submit]:hover,.dt-exact #delegation-continuation form>button[type=submit]:focus{color:#fff;font-size:12px}
.dt-exact .dt-work-strip .dt-case-control:disabled{opacity:.4;cursor:not-allowed;background:transparent}
[data-tacit-live-status][data-tacit-status-stale] .dt-work-spinner{animation:none!important;opacity:.4}
`
