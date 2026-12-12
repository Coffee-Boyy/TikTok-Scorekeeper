const stagePicker = document.querySelector("#stage-picker");
const stagePickerFields = stagePicker.querySelector(".stage-picker-fields");
const stagePickerReset = stagePicker.querySelector("button");
let stagePickerContext;
let stagePickerSignature;
let stageDraft;

function selectedStageIds() {
  if (stagePicker.hidden || !stageDraft || !state.nextStage) return undefined;
  return stageDraft.some((id, index) => id !== state.nextStage.ids[index]) ? [...stageDraft] : undefined;
}

function updateStagePickerControls() {
  const ids = stageDraft ?? state.nextStage.ids;
  for (const select of stagePickerFields.querySelectorAll("select")) {
    select.value = ids[Number(select.dataset.position)];
  }
  stagePickerReset.disabled = !selectedStageIds() || Boolean(state.show.readyLineup);
}

function renderStagePicker() {
  const plan = state.nextStage;
  const enoughGuests = plan?.mode === "multi" ? plan.ids.length >= 3 : plan?.mode === "duel" ? plan.ids.length === 2 : Boolean(plan?.ids.length);
  stagePicker.hidden = state.connection.state !== "connected" || !enoughGuests;
  if (stagePicker.hidden) return;

  const participants = new Map(state.show.participants.map(item => [item.id, displayName(item.name) || item.handle || "Guest"]));
  const context = JSON.stringify([state.show.id, state.show.rounds.at(-1)?.id, state.roomPresets?.activeId,
    state.format.mode, state.format.members, state.format.positions]);
  if (context !== stagePickerContext) {
    stagePickerContext = context;
    stageDraft = undefined;
  }
  if (state.show.readyLineup || stageDraft && (stageDraft.length !== plan.ids.length ||
      stageDraft.some(id => !plan.available.includes(id)))) stageDraft = undefined;
  const options = plan.available.map(id => [id, participants.get(id) || "Guest"]);
  const signature = JSON.stringify([plan.mode, plan.ids.length, options, Boolean(state.show.readyLineup)]);
  if (signature !== stagePickerSignature) {
    stagePickerSignature = signature;
    const fields = plan.ids.map((_, index) => {
      const label = document.createElement("label");
      const select = document.createElement("select");
      select.dataset.position = String(index);
      select.disabled = Boolean(state.show.readyLineup);
      select.replaceChildren(...options.map(([id, name]) => new Option(name, id)));
      const title = plan.mode === "duel" ? (index === 0 ? "Defender" : "Challenger")
        : plan.mode === "multi" ? "Position " + (index + 1) : "On stage";
      label.append(title, select);
      return label;
    });
    stagePickerFields.replaceChildren(...fields);
  }
  updateStagePickerControls();
}

stagePickerFields.addEventListener("change", event => {
  const select = event.target.closest("select");
  if (!select || !state.nextStage) return;
  stageDraft ??= [...state.nextStage.ids];
  const index = Number(select.dataset.position);
  const existing = stageDraft.indexOf(select.value);
  if (existing >= 0) stageDraft[existing] = stageDraft[index];
  stageDraft[index] = select.value;
  updateStagePickerControls();
});

stagePickerReset.addEventListener("click", () => {
  if (!state.nextStage) return;
  stageDraft = undefined;
  updateStagePickerControls();
});
