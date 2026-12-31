# LAST CALL | Final hackathon research

31 December 2026 · Decision memo for Hack-Mas · Supersedes the pitch in LAST_CALL.md

**Problem.** During floods, families ask for help through scattered messages. By the time a team arrives, the family may have moved or the entrance may be blocked. How can rescuers get the latest information before they set out?

**Product.** A mobile disaster aid app for residents, relatives, relief coordinators and field teams. Demonstrate one urban flood in a Maharashtra neighbourhood. Support evacuation, medical assistance requests, food, water and shelter. One underlying workflow handles every request.

## 1. What actually breaks

| Evidence | Product decision |
|---|---|
| [Chennai Cares volunteers, 2023](https://www.thenewsminute.com/tamil-nadu/volunteering-during-2023-chennai-floods-the-challenges-and-silver-linings) described network outages, residents conserving battery, families changing their minds about evacuation and an officer acting on messages sent days earlier. | Save when something was observed separately from when it arrived. Ask only for missing information. Keep an unreachable person visible. |
| [Former NDRF Director General O. P. Singh](https://economictimes.indiatimes.com/opinion/interviews/chennai-floods-was-the-largest-rescue-operation-ever-by-ndrf-op-singh-dg/articleshow/50390863.cms) described narrow roads and the limits of different boats in Chennai. [Chennai boat crews](https://indianexpress.com/article/cities/chennai/unsung-heroes-boatmen-saved-lives-cyclone-michaung-flooded-9063137/) worked amid major telecom disruption. | Track access for specific equipment and entrances. A van obstruction tells us nothing conclusive about foot or boat access. |
| [Kerala volunteers abroad](https://economictimes.indiatimes.com/news/politics-and-nation/keralites-abroad-use-websites-facebook-and-whatsapp-to-coordinate-rescue-operations/articleshow/65481855.cms) verified and mapped requests remotely. | Offer “For me” and “For someone else.” Never default a remote caller's GPS to the emergency location. |
| [1] [Guntha, Rao and Shivdas](https://consensus.app/papers/details/w:33ccac32-d985-49f4-8fdd-6bc7f9404d92/) reported incomplete and unverifiable information from actual deployments during two Kerala floods. [Young et al.](https://researchonline.ljmu.ac.uk/id/eprint/23709/1/Social%20sensing%20of%20flood%20impacts%20in%20India%20A%20case%20study%20of%20Kerala%202018.pdf#page=4) describe ambiguity between duplicates and follow-ups. | Preserve originals. Treat forwards as leads. Require a person to link uncertain reports. |

**Verdict.** The evidence supports delays, changing requests and access problems. I found no defensible frequency estimate for mistaken closure after partial rescues. Drop that pitch. Keep an ordinary “more assistance needed” status. Published firsthand accounts informed this review. No original responder interviews or field trials were conducted.

## 2. Where the app fits in India

- [ERSS 112](https://www.pib.gov.in/PressReleasePage.aspx?PRID=1895478&lang=2&reg=3) already accepts emergency reports through several channels. Dispatchers assign units and monitor missions. Keep a direct 112 call option visible. Never send a demo incident to a public helpline.
- [NDMA](https://mha.gov.in/files/policies_guidelines_document/NPDM_101209.pdf#page=10) sets national policy and guidelines. [Sachet](https://sachet.ndma.gov.in/) distributes official alerts. [Maharashtra's district authorities](https://sdma.maharashtra.gov.in/en/institutional-mechanisms-for-response/) coordinate local response. [State and district control rooms](https://sdma.maharashtra.gov.in/en/faqs/) monitor conditions and coordinate resources. Police, fire, SDRF and NDRF have operational roles. [NDRF flood procedures](https://www.ndrf.gov.in/sites/default/files/FLOOD.pdf#page=10) describe formal deployment requests.
- **First operator** — one flood-relief NGO with a coordinator and known teams. Residents submit directly or a volunteer records a phone call or pasted message. The coordinator contacts emergency services through existing channels for urgent cases, records any acknowledgement and assigns only their own authorized teams. Crews report changes and outcomes. A coordinator verifies closure. No automatic access to government dispatch, private WhatsApp groups or live fleet data is assumed.

## 3. What to build

**Resident** — Open a link, choose who needs help, select a need or record a short voice note, optionally share a location. Submit immediately. Show server receipt, team acceptance and later updates separately. Provide a private status link.

**Coordinator** — See every incoming request before AI finishes. Show a list alongside the map so unlocated cases remain visible. Review evidence, correct fields, request clarification and assign an available team with relevant capabilities. Preserve a channel for manual intake throughout.

**Responder** — Accept or decline, read the latest brief, report an obstacle by voice, acknowledge changes and record what happened. Use a single mobile web app with role-specific views.

### Differentiator 1 — What changed since this team last checked?

“Mummy flat 204 mein hain” becomes “Ab terrace par hain, paani badh raha hai.” Show **Moved from flat 204 to terrace · water rising** with the source and time. A delayed forward mentioning 204 must not move the person back. Each team acknowledges the specific update it saw. A new team receives the latest brief and pending questions.

AI extracts changes, negation and uncertainty from natural speech. Code compares confirmed versions and tracks acknowledgements. An urgent incoming message appears for review immediately, even when its timestamp is uncertain. Never infer that silence means safety.

### Differentiator 2 — One field report helps multiple households

A crew says “East gate par ped gira hai, van nahi aa sakti.” AI proposes **East gate · van access blocked · other modes unknown**. A coordinator confirms the entrance on the map. All open cases using that entrance get a warning, including a separate family requesting water. Cases at the west gate stay separate. New assignments see unresolved warnings too.

Keep the source, observation time, transport type and review status. Conflicting or ageing reports require rechecking. Warnings never turn into automatic clearance or route advice. Share only the obstacle across cases. Never expose another household's details.

### Competition and defensible claim

| Existing work | Already covered |
|---|---|
| [Jal Raksha and Helpmonk](https://www.hindustantimes.com/india-news/tech-to-the-rescue-new-apps-aid-relief-rehabilitation-of-assam-s-floodaffected-101786168718389.html) | WhatsApp voice intake, location, aid dashboards and status updates |
| [Kerala Rescue](https://github.com/raksha-life/rescuekerala) and [Ushahidi](https://docs.ushahidi.com/uchaguzi-support/digital-response-teams/verification) | Crowdsourced requests, volunteer coordination, verification and escalation |
| [ReliefStream](https://github.com/haresh-sai06/reliefstream) | AI extraction, repeated messages, household separation, map, assignments and manual review |
| [Setu](https://github.com/Sidvortex/Setu) and [ResQNova](https://github.com/gmunish3307/ResQNova/blob/main/RESQNOVA_COMPLETE_DOCUMENTATION.md) | Blocked roads, reachability and multi-agency handoffs |

The distinction to demonstrate is **who needs to know about a change**. One household's move goes to its own team. One confirmed obstruction goes to every affected team without merging families. Public descriptions support this comparison. They do not prove exclusivity or field performance.

## 4. One implementation stack

| Layer | Decision |
|---|---|
| App | React, Vite and TypeScript as a mobile PWA. Serve the built client and API on one Node 24 Express instance over HTTPS with persistent disk. Poll for changes every five seconds while open. |
| Data | [Built-in SQLite](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html). Store reports, cases, teams, assignments, access points, warnings and acknowledgements. Use one database writer. This design needs persistent storage and a single running service. |
| Voice | Record up to 25 seconds. Decode in browser and encode mono PCM WAV. Use [Gnani REST](https://docs.gnani.ai/api/STT/quickstart), POST https://api.vachana.ai/stt/v3 from the server with audio_file, model prisma-v3.0 and language_code indic-auto. Test Hindi, Marathi, English and Hinglish. [Gnani FAQ](https://docs.gnani.ai/api/STT/faq) gives a 30-second REST limit and lists WAV, not WebM. Queue at one request per second on the documented entry tiers. Compare local landmark hints with no hints. |
| AI | [Gemini 3.6 Flash](https://ai.google.dev/gemini-api/docs/models/gemini-3.6-flash), one [structured extraction](https://ai.google.dev/gemini-api/docs/structured-output) per message, validated with Zod. Extract affected place, reporter relation, need, time, movement, access mode, uncertainty and supporting phrases. Unknown fields stay null. No autonomous dispatch, clinical decisions or access to write tools. |
| Landmarks | [Leaflet](https://leafletjs.com/examples/geojson/) with a small [OpenStreetMap GeoJSON export](https://wiki.openstreetmap.org/wiki/Overpass_turbo/GeoJSON), [attribution](https://www.openstreetmap.org/copyright), local aliases in three scripts and manually checked entrances. Match names using Fuse.js. If ambiguous, show two candidates and ask one question. The model never invents coordinates. |
| Connectivity | Cache the interface and local geography after first load. Queue unsent reports in [IndexedDB](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API) with a unique ID. Send text and location before large audio when available. Retry on reopen, reconnect and manual tap. Never depend exclusively on [background sync](https://developer.mozilla.org/en-US/docs/Web/API/Background_Synchronization_API). |

**Keep it simple.** Use a single workflow that reads a report, proposes changes, waits for confirmation where necessary and delivers updates. No vector database, model training, multi-agent framework, live traffic engine or additional messaging infrastructure.

### Failure handling

- **Different families** — Deduplicate transport retries by event ID only. Use a private case link for follow-ups. Treat similar messages as possible matches. Shared phone, building, surname or GPS alone cannot link households. Every link is reversible.
- **Bad AI output** — Keep the original available to authorized reviewers. Show conflicts side by side. Failed transcription goes to manual playback. If AI is unavailable, keep intake, assignment, status and manual warnings operational.
- **Dead network** — Display “Saved on this phone · not sent” until acknowledged by the server. If voice service exists, offer 112. A new visitor cannot load an uncached site offline. With no working link or power, the app cannot transmit. A connected relative or control-room operator can submit separately. Cloud speech processing requires connectivity.
- **Privacy** — Use fictitious cases and consenting demo speakers. Explain external processing and allow text-only submission. Keep exact locations and contacts restricted to the coordinator and assigned personnel. Avoid logging raw content. Delete synced drafts and demo data after the session. [Google's terms](https://ai.google.dev/gemini-api/terms) restrict sensitive data on unpaid services. A real deployment needs approved providers, data handling agreements, retention policy and responder review.

## 5. Verification and demonstration

Use [the synthetic replay](LAST_CALL_replay.csv) with 16 deliveries, five households and a fictional complex. The east and west gates are distinct. Both have nearby temples. Event IDs are for retry detection. Case IDs, access IDs, event types and expected outcomes are answer labels. Withhold those labels when evaluating AI. Feed only the message, available metadata, authorized case context and candidate places.

**Local feasibility check.** An in-memory Node 24.18 and SQLite 3.53.1 experiment passed seven assertions using supplied labels. Two households initially depended on the east gate. After one acknowledgement only B was pending. After E arrived, B and E were pending. Replaying the whole file preserved 15 unique events, five households, Marathi digits and the newer terrace report. This tested database rules only.

**Live status.** The shell exposed a Gemini model setting and key variable. A model-list request failed with network EACCES. No Gnani key was visible in the shell. Neither provider was verified end to end. The first integration test should be one actual phone recording through WAV conversion, Gnani, Gemini and the review screen.

**Evaluation before judging**

1. Record 12 original clips across Hindi, Marathi, English and Hinglish, including noise, negation, landmarks and numbers. Score correctly extracted critical facts against human labels. [IndicVoices](https://ai4bharat.iitm.ac.in/datasets/indicvoices/) is optional speech material. It does not establish emergency accuracy.
2. Replay the same events in a plain inbox and in the app. Alternate order across testers. Measure median time to correctly identify affected teams, missed changes, incorrect household links and unrelated alerts. Report counts and sample size. Do not claim lives saved or faster real-world arrival.
3. Test airplane mode, duplicate submission, stale updates, two similar addresses, provider failure and reassignment. Require zero silent drops, false delivery receipts, automatic family merges or invented map pins on the scripted cases.
4. For a field pilot, ask one local coordinator and one crew lead to replay cases and explain their current handoff, who can confirm access and which alerts they would ignore. Until then, adoption and time saved remain hypotheses.

**Build order.** First finish text request → coordinator review → team acceptance → resident status. Next complete a real voice round trip. Then demonstrate the private household update and shared entrance warning on two devices. Finish with offline retry and the manual fallback.
