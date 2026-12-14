/* The browser extracts vocal events. Both ends calculate the same score from
   integers in cents and thousandths of a beat. No waveform is retained. */
(function () {
  'use strict';
  const version='sight-35';
  const clamp=x=>Math.max(0,Math.min(1,x));
  const median=values=>{
    const s=[...values].sort((a,b)=>a-b),i=s.length>>1;
    return s.length ? (s[i]+s[s.length-1-i])/2 : 0;
  };
  const mean=a=>a.length ? a.reduce((x,y)=>x+y,0)/a.length : 0;
  const fall=(x,full,zero)=>clamp((zero-x)/(zero-full));
  const curve=[[35,1],[50,.9],[75,.6],[100,.2],[120,0]];
  function credit(c){
    const e=Math.abs(c);
    if(e<=35)return 1;
    for(let i=1;i<curve.length;i++){
      const [x,y]=curve[i], [a,b]=curve[i-1];
      if(e<=x)return b+(y-b)*(e-a)/(x-a);
    }
    return 0;
  }

  // A stable pitch transition, a new voiced run, or a marked dip and recovery
  // in energy is evidence for an attack. A score boundary alone never is.
  class Rhythm {
    constructor(){this.frames=[];}
    sample(beat,midi,level,bpm){
      if(!Number.isFinite(beat)||beat<0)return;
      const f=this.frames, t=Math.round(beat*1000);
      if(f.length && t<=f[f.length-1].t){
        if(t===f[f.length-1].t)return;
        while(f.length && f[f.length-1].t>=t)f.pop();
      }
      f.push({t,midi,level,unit:bpm/60});
    }
    attacks(){
      const f=this.frames, attacks=[];
      let last=-1, peak=0, dip=false;
      for(let i=0;i<f.length-2;i++){
        const a=f[i], b=f[i+1], c=f[i+2];
        const prev=f[last],old=f[i-2];
        // A 2048-sample pitch window can bridge short consonants. Watch
        // shorter RMS windows even while the YIN estimate is unvoiced.
        if(peak && a.level<peak*.30)dip=true;
        peak=Math.max(a.level,peak*.93);
        if(a.midi==null)continue;
        const restart=!prev || (i-last>1 && a.t-prev.t>=48*a.unit) ||
          (dip && a.level>peak*.58 && a.level>.0025);
        const stable=b.midi!=null && c.midi!=null && c.t-a.t<=110*a.unit &&
          Math.abs(b.midi-c.midi)<.65 && Math.abs(a.midi-b.midi)<.8;
        const step=stable && prev && old?.midi!=null &&
          Math.abs(median([a.midi,b.midi,c.midi])-median([prev.midi,old.midi]))>=.72 &&
          Math.abs(old.midi-prev.midi)<.7;
        if((restart||step) && stable){
          if(!attacks.length || a.t-attacks.at(-1).t>=68*a.unit)attacks.push(a);
          dip=false;
        }
        if(stable || !restart)last=i;
      }
      return attacks;
    }
    // Use one tempo for the entire take. Only accept a new grid when every
    // onset is present and the sequence supports a consistent tempo.
    align(scope){
      const events=this.attacks(), n=scope.length;
      if(n<6 || events.length!==n || scope[0].s!==0)return null;
      const half=Math.floor(n/2);
      const scale=median(events.slice(half).map((a,i)=>
        (a.t-events[i].t)/(1000*(scope[i+half].s-scope[i].s))));
      if(scale<.8 || scale>1.25 || Math.abs(1-scale)<.005)return null;
      const offsets=events.map((a,i)=>a.t-1000*scale*scope[i].s);
      const lag=median(offsets);
      if(Math.abs(lag)>250 || offsets.some((v,i)=>Math.abs(v-lag)>Math.min(250,scope[i].d*400)))return null;
      const track=new Rhythm();
      track.frames=this.frames.map(v=>({...v,t:Math.round((v.t-lag)/scale),unit:v.unit/scale}));
      track.scale=scale;
      return track;
    }
    measure(scope,cents){
      const f=this.frames,attacks=this.attacks();
      // Match each attack at most once. Remove a common input/output delay
      // for alignment, without correcting individual late or early entries.
      const starts=scope.map(n=>Math.round(n.s*1000));
      const nearest=(time,list)=>{
        let best=null;
        for(const a of list)if(!best || Math.abs(a.t-time)<Math.abs(best.t-time))best=a;
        return best;
      };
      const offsets=starts.map(t=>{
        const a=nearest(t,attacks);
        return a && Math.abs(a.t-t)<=Math.min(220,150*a.unit) ? a.t-t : null;
      }).filter(x=>x!==null);
      const lag=offsets.length>=3?Math.round(median(offsets)):0;
      let previous=-Infinity;
      const matched=scope.map((n,i)=>{
        if(cents[i]==null)return null;
        const t=starts[i]+lag;
        const a=nearest(t,attacks.filter(x=>x.t>previous));
        if(!a || Math.abs(a.t-t)>Math.min(450,500*(a.t<t && i ? n.s-scope[i-1].s : n.d)))return null;
        previous=a.t;
        return a;
      });
      // Use a single forward pass over the voiced frames to measure releases.
      let k=0;
      return matched.map((attack,i)=>{
        if(!attack)return null;
        const limit=matched.slice(i+1).find(Boolean)?.t ?? Infinity;
        while(k<f.length && f[k].t<attack.t)k++;
        let end=attack.t;
        for(;k<f.length && f[k].t<limit;k++){
          const v=f[k];
          if(v.t-end>75*attack.unit)break;
          if(v.midi!=null)end=v.t;
        }
        return [attack.t,Math.max(1,end-attack.t)];
      });
    }
  }

  // Missing notes contribute no pitch credit. Average only observed adjacent
  // intervals, never bridge gaps, and apply coverage once to the measured work.
  function grade(cents,timing,scope,mode='relative'){
    const n=cents.length, validNotes=cents.filter(c=>c!=null),valid=validNotes.length;
    const coverage=n?valid/n:0, pairs=[];
    for(let i=1;i<n;i++){
      if(cents[i]==null || cents[i-1]==null)continue;
      let diff=cents[i]-cents[i-1];
      if(mode==='octave')diff=((diff+600)%1200+1200)%1200-600;
      pairs.push(credit(diff));
    }
    const width=Math.max(1,Math.floor(valid/3));
    const trend=median(validNotes.slice(-width))-median(validNotes.slice(0,width));
    const drift=mode==='octave'?((trend+600)%1200+1200)%1200-600:trend;
    const pitch=(n===1?70:40)*mean(validNotes.map(credit))*coverage;
    const interval=n===1?0:25*mean(pairs)*coverage;
    const tuning=n>1 && valid>=2 ? 5*credit(drift)*coverage : 0;
    const melody=pitch+interval+tuning;
    if(!timing)return {valid,pitch,interval,tuning,melody,score:Math.round(melody*100/70)};
    const ratios=[], lengths=[], issues=[], steps=[];
    let breaks=0, hits=0, last=-1;
    for(let i=0;i<n;i++){
      const note=scope[i], row=timing[i];
      if(cents[i]==null)continue;
      if(!row){
        lengths.push(0);
        issues.push({i,reason:i && note.p===scope[i-1].p?'同音请重新起音':'起音未分清'});
        continue;
      }
      hits++;
      const fraction=row[1]/(1000*note.d);
      const length=fall(Math.abs(fraction-.92),.30,.84);
      lengths.push(length);
      if(length<.65)issues.push({i,reason:fraction<.92?'收音过早':'拖音过长'});
      if(last>=0){
        const prev=scope[last], before=timing[last];
        const rest=note.s-prev.s-prev.d;
        const silence=(row[0]-before[0]-before[1])/1000;
        if(last===i-1){
          const ratio=(row[0]-before[0])/(1000*(note.s-prev.s));
          ratios.push(ratio);
          steps.push({ratio,i});
          if(rest>.05 && silence<rest*.5){
            lengths[lengths.length-1]=0;
            issues.push({i,reason:'休止不够'});
          }
        }
        const writtenRest=last===i-1?rest:0;
        if(silence-writtenRest>Math.max(.65,prev.d*.48))breaks++;
      }
      last=i;
    }
    const tempo=median(ratios)||1;
    const spacing=steps.map(({ratio,i})=>{
      const deviation=ratio/tempo-1;
      if(Math.abs(deviation)>.24)issues.push({i,reason:deviation<0?'起音偏早':'起音偏晚'});
      return fall(Math.abs(deviation),.16,.65);
    });
    const variation=ratios.slice(1).map((r,j)=>Math.abs(r-ratios[j])/tempo);
    const attackRate=hits/Math.max(1,valid);
    const spacingScore=10*mean(spacing)*attackRate*coverage;
    const sustain=6*mean(lengths)*coverage;
    const steadiness=ratios.length ? 4*fall(mean(variation),.20,.80)*attackRate*coverage : 0;
    const rhythm=spacingScore+sustain+steadiness;
    const finish=timing[n-1];
    const reachedEnd=!!finish && finish[1]>=scope[n-1].d*500;
    const continuous=3*clamp(1-breaks/Math.max(2,n*.1))*coverage*attackRate;
    const completeness=5*coverage+continuous+(reachedEnd?2:0);
    const score=Math.round(melody+rhythm+completeness);
    return {score,valid,hits,pitch,interval,tuning,melody,rhythm,spacingScore,sustain,
      steadiness,completeness,breaks,reachedEnd,issues};
  }

  function validTiming(timing,cents,scope){
    if(!Array.isArray(timing)||timing.length!==scope.length)return false;
    let end=-1;
    const max=Math.round((scope.at(-1).s+scope.at(-1).d)*1000);
    return timing.every((row,i)=>{
      if(row===null)return true;
      if(cents[i]===null || !Array.isArray(row) || row.length!==2)return false;
      const [start,d]=row;
      if(!Number.isInteger(start)||!Number.isInteger(d)||start<0||start<end||d<1||
         start+d>max+10 || Math.abs(start-scope[i].s*1000)>680)return false;
      end=start+d;
      return true;
    });
  }
  const api={version,Rhythm,grade,validTiming,credit};
  if(typeof module!=='undefined')module.exports=api;
  else window.SightReading=api;
})();
