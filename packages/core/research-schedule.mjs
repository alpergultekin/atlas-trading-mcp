import fs from "node:fs/promises";
import path from "node:path";
import { getDataDirectory } from "./storage-path.mjs";

const format = (date, options) => new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",...options}).format(date);
export function marketClock(now=new Date()) {
  const parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23",weekday:"short"}).formatToParts(now).map(p=>[p.type,p.value]));
  return {date:parts.year+"-"+parts.month+"-"+parts.day,minute:Number(parts.hour)*60+Number(parts.minute),weekday:parts.weekday};
}
const dateKey=d=>d.toISOString().slice(0,10);
const utc=(y,m,d)=>new Date(Date.UTC(y,m-1,d));
function observed(d) { const n=new Date(d); if(n.getUTCDay()===6)n.setUTCDate(n.getUTCDate()-1);else if(n.getUTCDay()===0)n.setUTCDate(n.getUTCDate()+1);return dateKey(n); }
function nth(y,m,weekday,n) {const d=utc(y,m,1);return utc(y,m,1+(weekday-d.getUTCDay()+7)%7+7*(n-1));}
function last(y,m,weekday) {const d=utc(y,m+1,0);return utc(y,m,d.getUTCDate()-(d.getUTCDay()-weekday+7)%7);}
function easter(y) {
  const a=y%19,b=Math.floor(y/100),c=y%100,d=Math.floor(b/4),e=b%4,f=Math.floor((b+8)/25),g=Math.floor((b-f+1)/3),h=(19*a+b-d-g+15)%30,i=Math.floor(c/4),k=c%4,l=(32+2*e+2*i-h-k)%7,m=Math.floor((a+11*h+22*l)/451),month=Math.floor((h+l-7*m+114)/31),day=(h+l-7*m+114)%31+1;
  return utc(y,month,day);
}
export function marketSession(date) {
  const y=Number(date.slice(0,4)), d=new Date(date+"T12:00:00Z");
  if(!Number.isFinite(y)||[0,6].includes(d.getUTCDay()))return {open:false,early:false};
  const goodFriday=easter(y);goodFriday.setUTCDate(goodFriday.getUTCDate()-2);
  const holidays=new Set([observed(utc(y,1,1)),observed(utc(y+1,1,1)),dateKey(nth(y,1,1,3)),dateKey(nth(y,2,1,3)),dateKey(goodFriday),dateKey(last(y,5,1)),observed(utc(y,6,19)),observed(utc(y,7,4)),dateKey(nth(y,9,1,1)),dateKey(nth(y,11,4,4)),observed(utc(y,12,25))]);
  if(holidays.has(date))return {open:false,early:false};
  const thanksgiving=nth(y,11,4,4);thanksgiving.setUTCDate(thanksgiving.getUTCDate()+1);
  const early=date===dateKey(thanksgiving)||date===dateKey(utc(y,7,3))||date===dateKey(utc(y,12,24));
  return {open:true,early};
}
export const SESSION_PHASE_LABELS = Object.freeze({
  pre_market: "Seans öncesi",
  regular: "Normal seans",
  after_hours: "Seans sonrası",
  overnight: "Gece seansı",
  closed: "Kapalı"
});
export function marketPhase(now=new Date()) {
  const clock = marketClock(now instanceof Date ? now : new Date(now));
  const session = marketSession(clock.date);
  const weekday = clock.weekday;
  const minute = clock.minute;
  const regularEnd = session.early ? 780 : 960;
  const afterEnd = session.early ? 1020 : 1200;
  let phase = "closed";
  if (weekday === "Sat") phase = "closed";
  else if (weekday === "Sun") phase = minute >= 1200 ? "overnight" : "closed";
  else if (!session.open) phase = "closed";
  else if (minute < 240) phase = "overnight";
  else if (minute < 570) phase = "pre_market";
  else if (minute < regularEnd) phase = "regular";
  else if (minute < afterEnd) phase = "after_hours";
  else if (weekday === "Fri") phase = "closed";
  else phase = "overnight";
  return {
    ...clock,
    early: Boolean(session.early),
    sessionOpen: Boolean(session.open),
    phase,
    phaseLabel: SESSION_PHASE_LABELS[phase] || SESSION_PHASE_LABELS.closed,
    tradable: phase !== "closed"
  };
}
export function dueSlot(now, config) {
  if(!config.enabled)return null;
  const clock=marketClock(now), session=marketSession(clock.date);
  if(!session.open)return null;
  const slots=config.frequency===2 ? [615,session.early?750:930] : [615];
  const slot=slots.find(m=>clock.minute>=m && clock.minute<m+15);
  return slot===undefined ? null : clock.date+"/"+slot;
}
export function normalizeSchedule(value={}) {
  return {enabled:typeof value.enabled==="boolean"?value.enabled:true,frequency:value.frequency===2?2:1,lastSlot:typeof value.lastSlot==="string"?value.lastSlot:null};
}
export function researchFile(name) {return path.join(getDataDirectory(),name);}
export async function readResearchFile(name,fallback) {
  try{return JSON.parse(await fs.readFile(researchFile(name),"utf8"));}catch{return fallback;}
}
const researchWriteChains = new Map();

function uniqueTempPath(filePath) {
  return `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
}

async function writeResearchFileAtomic(name, value) {
  const dir = getDataDirectory();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = researchFile(name);
  const tmp = uniqueTempPath(file);
  try {
    await fs.writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
}

export async function writeResearchFile(name, value) {
  const file = researchFile(name);
  const previous = researchWriteChains.get(file) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => writeResearchFileAtomic(name, value));
  researchWriteChains.set(file, next);
  try {
    await next;
  } finally {
    if (researchWriteChains.get(file) === next) researchWriteChains.delete(file);
  }
}
