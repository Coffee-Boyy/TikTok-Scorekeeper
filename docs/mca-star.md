# MCA Star walkthrough and operator guide

The reference is a 3 minute 20 second phone recording of a monitor with spoken English guidance. The presenter explains the workflows the studio uses and opens several other screens without demonstrating their behavior. The additional still shows a crew banner, four awards, an RT clock and two rows of gift actions. This guide separates what was visible or narrated from the behavior chosen for this app.

## First show

1. Run the app with `npm start`. In **Team settings**, choose one of eight slots. Give the slot a name and choose the mode. Use **Import guests** after connecting, **Copy active cast** to reuse a lineup, or **+ Dancer** to set up before going live.
2. Enter each dancer’s name, optional TikTok handle or numeric ID, gift name, side and optional portrait or emoji. The menu includes known and previously seen gifts. A typed name also works. Save the configuration.
3. On **Home**, choose that slot. Use **Lead** to move a dancer to the front and **Next lineup** to move the current group to the back. For three-person PK, the first three compete and everyone else waits.
4. **Start collection** tracks the active slot between rounds. **Start round** also starts collection if needed. Pause, resume or end the round from Home. A timed round ends at its deadline. An untimed round runs until End. Stop collection before editing the active cast. **Reset** discards an unfinished round and keeps cumulative totals. **Clear totals** begins a new collection for that slot.
5. Review **Round**, **Totals**, **Supporters** and **History**. Expand a supporter to see the coin breakdown by dancer. Use **Live scoreboard** to correct an assignment. Corrections affect the ledger, current collection and running round. Completed results stay frozen. History retains the last 100 completed rounds, including earlier shows.
6. Use **Data report** for show, day and range analysis and CSV export. These reports use the gift ledger. Chat votes, manual menu adjustments and effect tests do not create gift transactions.

## Browser sources

Use **Copy overlay link** in the relevant editor. The sources run on the scorekeeper computer at `http://127.0.0.1:17342`. Keep the app open. Use transparent browser sources with zero browser margins. Sizes below are starting points. Adjust the height for long lists and crop unused space in the streaming application.

| Source | Path | Suggested width × height |
| --- | --- | --- |
| Complete crew composition | `/board?view=scene` | 1260 × 680 |
| Crew logo and name | `/board?view=banner` | 500 × 160 |
| Four profile borders | `/board?view=badges` | 1260 × 330 |
| Single award | `/board?view=badge0` through `badge3` | 400 × 480 |
| Gift actions | `/board?view=menu` | 1260 × 330 |
| Independent RT clock | `/board?view=timer` | 400 × 100 |
| Active configuration | `/board?view=active` | 440 × 900 |
| Fixed configuration | `/board?view=slot0` through `slot7` | 440 × 900 |
| Active collection | `/board?view=totals` or `supporters` | 400 × 900 |
| Original show scoreboard | `/overlay` | 1920 × 1080 |

**Extras → Crew & gifts** switches the four parts of the composition on or off. Each part also has a separate editor and URL. Draft changes appear in the app preview. Save before copying a link or using a control. Test buttons send effects to connected sources.

- **Crew banner** accepts a logo and crew name. **Profile border** includes four independent award positions. Edit the title, name, frame and photo. The name can follow the round leader, leading supporter or top liker. A leader’s cast photo takes precedence over the manual image. The initial award labels are MVP, Xmas Queen, Xmas King and PK Star.
- **Gift menu** places seven tiles in the first row and six around a central opening below. Each tile has its own visibility, action, gift match, picture or emoji, and count switch. Long actions can scroll. **+** and **−** adjust the matching gift’s displayed count, separate from the points ledger. Tied positive leaders share the gold highlight. Repeated gift names share counts.
- **Timer** supplies the RT field. Choose a label, duration, count direction and end text. It runs separately from the competitive round. Both clocks use deadlines so reloading a browser source rejoins the current time.
- The sample gift names and emoji are editable approximations. Confirm the exact received gift names before going live. The reference is a composite image, so the editors accept your own portraits, logo and icon art. Imported images are center-cropped to squares and stored locally. Team backups contain configuration data and local image references. Copy the app’s `studio-images` directory as well when moving those images to another computer.

## What the recording shows

| Time | Evidence from picture and narration | Implementation and interpretation |
| --- | --- | --- |
| 00:00–00:20 | Home Page, Team Setting, Data Report, Extras, named presets, cast and backup controls | Four work areas plus the preserved live scoreboard. Eight named slots with up to twelve cast members each, previews, JSON backup and restore. |
| 00:20–00:33 | Creator Battle with two opposing sides and a second timed versus display | Team A/B totals and a separate one-on-one mode. Teams use cast assignments. The first two in the queue form a duel. The presenter was unsure about the second format. |
| 00:33–00:50 | Freedom voting for one dancer, two-minute clock and KPI color thresholds | Single lead, configurable clock, gift or comment rules, and colored progress segments. Edit increasing goals as comma-separated numbers. |
| 00:50–01:02 | Stage levels, scrolling voting and ranking controls | Stage labels and numbered thresholds, score, rank, supporter, gift and layout controls. Crossing a goal advances the display. The demo did not specify automatic bonuses or elimination rules. |
| 01:02–01:19 | Multi-player PK selector from three to eight | Seat count, queue, timed and untimed rounds, horizontal or vertical display. |
| 01:19–01:47 | CENTER, ORDERCENTER, MVP, ORDERMVP, VOTE, member and gift pickers | Editable presets. Order shows lineup order, MVP sorts by cumulative points, VOTE defaults to gifts plus comments. The exact sticker sorting rules were unclear. |
| 01:47–01:58 | Copy link for the streaming application | Stable links for a fixed slot, the current board or individual widgets. |
| 01:58–02:22 | Collection, three-minute PK, waiting list, round data, dancer rankings, supporters and history | Separate round and collection controls with frozen results, totals, supporter breakdown and review. |
| 02:22–02:30 | Data Report tab briefly shown | Existing local reports retained. The walkthrough does not establish every MCA export or metric. |
| 02:30–02:39 | Profile borders displayed over the stream | Original frame designs with editable titles, images and dynamic names. |
| 02:39–02:42 | Voting Tool editor | Timed poll with numbered or named comments, gifts in option order, optional one-comment limit, and live totals. |
| 02:42–02:48 | Lucky Game wheel and Lucky Fans draw | Configurable segments, animated spin and quick pick. Draw up to five distinct eligible viewers from comments, gifts, follows, likes or joins. Recent draws remain visible. |
| 02:48–02:53 | Check-in and goals for gifters, likes and follows | Unique check-ins, recent names, date and independent progress bars. A zero target hides a goal. |
| 02:53–03:02 | Interactive Fountain, Gift Fireworks and animated previews | Likes and gifts trigger particles, configurable intensity and duration, gift filters, and test buttons. |
| 03:02–03:12 | Top Liker, Gift Counter and Multi Team Rank with a code field | Ranked likes, counts or coins by gift, optional goals and local team totals. External invitation codes and synchronized scoring across separate installations are outside this implementation. |
| 03:12–03:20 | Timer and Label Printer previews | One standalone clock in addition to the round clock. The animated label supports gift, comment, follow and join triggers. It is an on-screen effect. |

## Scoring and verification boundaries

- The full show continues recording independently of the selected slot. Only one configured slot collects at a time. The multi-team board combines the selected local slots’ collected totals. A new room starts clean counters and preserves setups, images and round history.
- Completed gifts are scored when processed by the app. Pending streaks wait for completion. Repeated message IDs keep their original membership. A configured gift match during collection overrides ordinary automatic routing. Explicit manual assignments take priority. In solo modes the lead gets otherwise unassigned gifts. **Mapped gifts only** excludes unmatched gifts from the slot.
- Gift value uses the received coin value with quantity as the fallback. Quantity mode counts items. Chat accepts a lineup number or exact name, case-insensitive, once per identified viewer per round. Supporter rankings use reported gift coins, independent of the competition’s scoring unit.
- The vote widget operates independently of cast voting. The effects, activity trackers and menu can listen while the round is stopped. Reset clears the selected tool and pauses it. Filters and thresholds are operator choices. Reset a counter before collecting a new sample.
- The walkthrough does not reveal exact event timing, reconnect behavior, hidden settings, prize odds, or the external team protocol. This implementation uses local behavior. No native TikTok battle is created. Activity counts depend on the events delivered by the connected LIVE feed.
- Run `npm test` for automated checks. Before going on air, connect a rehearsal room, verify the actual gift and chat payloads, compare a short round with the ledger and check overlay sizing and transparency in the intended streaming application.
