/* Blxkhearted Xvn — soundtrack player. Tap-to-play only, no autoplay. */
(function(){
  if(window.__bxPlayer) return; window.__bxPlayer=true;
  var script=document.currentScript;
  var base=(script&&script.getAttribute('data-audio-base'))||
    (location.hostname.indexOf('alien-season')===0?'/audio/':'https://alien-season.vercel.app/audio/');
  /* Audio ships as small parts (deployment upload limits) and is reassembled in-browser. */
  var tracks=[
    ['All In','all-in',25],['Static In My Shadow','static-in-my-shadow',17],
    ['Wordplay','wordplay',16],['Patience','patience',21],
    ['Read a Room','read-a-room',10],['Realist','realist',5],
    ['Lyrical Heads','lyrical-heads',5],['Cold World','cold-world',18],
    ['15 Minutes','15-minutes',11],['Awful But Mine','awful-but-mine',8]
  ];
  var css='#bxp-btn{position:fixed;left:14px;bottom:14px;z-index:99999;background:#111;color:#f5c542;border:1px solid #f5c542;border-radius:999px;padding:10px 16px;font:600 14px system-ui,sans-serif;cursor:pointer;box-shadow:0 4px 18px rgba(0,0,0,.5)}'+
  '#bxp-panel{position:fixed;left:14px;bottom:62px;z-index:99999;width:min(300px,86vw);background:#101014;color:#eee;border:1px solid #333;border-radius:14px;padding:14px;font:14px system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.6);display:none}'+
  '#bxp-panel.open{display:block}#bxp-panel h4{margin:0 0 2px;font-size:15px;color:#f5c542}'+
  '#bxp-panel .sub{color:#999;font-size:12px;margin-bottom:10px}'+
  '#bxp-list{max-height:220px;overflow:auto;margin:8px 0}'+
  '#bxp-list button{display:block;width:100%;text-align:left;background:none;border:0;color:#ddd;padding:7px 8px;border-radius:8px;cursor:pointer;font:inherit}'+
  '#bxp-list button:hover{background:#1d1d24}#bxp-list button.on{color:#f5c542;background:#1d1a10}'+
  '#bxp-ctl{display:flex;gap:8px;align-items:center}#bxp-ctl button{background:#1d1d24;color:#eee;border:1px solid #333;border-radius:8px;padding:7px 11px;cursor:pointer;font:inherit}'+
  '#bxp-now{flex:1;font-size:12px;color:#bbb;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'+
  '#bxp-panel a{color:#f5c542;font-size:12px}';
  var style=document.createElement('style');style.textContent=css;document.head.appendChild(style);
  var btn=document.createElement('button');btn.id='bxp-btn';btn.type='button';
  btn.textContent='♪ BX Soundtrack';btn.setAttribute('aria-label','Open Blxkhearted Xvn soundtrack player');
  var panel=document.createElement('div');panel.id='bxp-panel';
  panel.innerHTML='<h4>♪ Blxkhearted Xvn</h4><div class="sub">Soundtrack — tap a song to play. Witness is the voice.</div>'+
    '<div id="bxp-ctl"><button id="bxp-play" type="button" aria-label="Play or pause">▶</button>'+
    '<button id="bxp-next" type="button" aria-label="Next track">⏭</button>'+
    '<button id="bxp-mute" type="button" aria-label="Mute or unmute">🔊</button>'+
    '<span id="bxp-now">Pick a track</span></div><div id="bxp-list"></div>'+
    '<a href="https://audiomack.com/blxkheartedxvn/song/wordplay-daily-16-day-3" target="_blank" rel="noopener">Audiomack</a> · '+
    '<a href="https://www.bandlab.com/track/b5b9144c-4a6b-420d-b8e1-aa535c33b256" target="_blank" rel="noopener">BandLab</a>';
  document.body.appendChild(btn);document.body.appendChild(panel);
  var audio=new Audio();audio.preload='none';var idx=-1;
  var list=panel.querySelector('#bxp-list'),now=panel.querySelector('#bxp-now'),
      playBtn=panel.querySelector('#bxp-play'),muteBtn=panel.querySelector('#bxp-mute');
  var items=tracks.map(function(t,i){
    var b=document.createElement('button');b.type='button';b.textContent=(i+1)+'. '+t[0];
    b.onclick=function(){play(i)};list.appendChild(b);return b;
  });
  var cache={};
  function load(i){
    if(cache[i]) return Promise.resolve(cache[i]);
    now.textContent='Loading '+tracks[i][0]+'…';
    var parts=[],chain=Promise.resolve();
    for(var n=0;n<tracks[i][2];n++)(function(n){
      chain=chain.then(function(){
        return fetch(base+'parts/'+tracks[i][1]+'.'+String(n).padStart(3,'0'))
          .then(function(r){if(!r.ok)throw new Error(r.status);return r.arrayBuffer()})
          .then(function(b){parts[n]=b});
      });
    })(n);
    return chain.then(function(){
      cache[i]=URL.createObjectURL(new Blob(parts,{type:'audio/mpeg'}));return cache[i];
    });
  }
  function play(i){
    if(i===idx&&!audio.paused){audio.pause();return}
    idx=i;sync();
    load(i).then(function(url){
      if(idx!==i)return;
      if(audio.src!==url)audio.src=url;
      return audio.play();
    }).catch(function(){now.textContent='Could not load — tap again';});
  }
  function sync(){
    playBtn.textContent=audio.paused?'▶':'⏸';
    btn.textContent=audio.paused?'♪ BX Soundtrack':'♪ '+tracks[idx][0];
    now.textContent=idx>=0?tracks[idx][0]+' — Blxkhearted Xvn':'Pick a track';
    items.forEach(function(b,i){b.classList.toggle('on',i===idx)});
  }
  audio.addEventListener('play',sync);audio.addEventListener('pause',sync);
  audio.addEventListener('ended',function(){play((idx+1)%tracks.length)});
  playBtn.onclick=function(){if(idx<0)play(0);else if(audio.paused)audio.play();else audio.pause()};
  panel.querySelector('#bxp-next').onclick=function(){play((idx+1+tracks.length)%tracks.length)};
  muteBtn.onclick=function(){audio.muted=!audio.muted;muteBtn.textContent=audio.muted?'🔇':'🔊'};
  btn.onclick=function(){panel.classList.toggle('open')};
})();
