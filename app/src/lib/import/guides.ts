/** How to bring notes from apps whose files Strata can't read: export to PDF, then import. */
export interface Guide {
  app: string;
  steps: [string, string, string];
}

/** Plugins may push more guides. */
export const GUIDES: Guide[] = [
  { app: "GoodNotes", steps: ["Open the notebook in GoodNotes.", "Tap Share, then Export, and choose PDF.", "Come back here and tap Import files."] },
  { app: "Samsung Notes", steps: ["Open the note in Samsung Notes.", "Tap More, then Save as file, and choose PDF.", "Come back here and tap Import files."] },
  { app: "OneNote", steps: ["Open the page or section in OneNote.", "Choose File, then Export, and pick PDF.", "Come back here and tap Import files."] },
  { app: "Notability", steps: ["Open the note in Notability.", "Tap Share, choose PDF, and save it.", "Come back here and tap Import files."] },
];
