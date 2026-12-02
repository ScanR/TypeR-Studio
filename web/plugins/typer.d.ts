// TypeR Studio plugins: what `typer` holds, for the editors that complete code as it is typed
// (Visual Studio Code and others read this file by themselves when it is in the plugin's
// folder). It runs nowhere: typer-api.md, next to it, is the reference, with examples.
//
// API version 1 (beta).

declare namespace Typer {
  interface Point { x: number; y: number }
  interface Rect { left: number; top: number; width: number; height: number }
  type Picture = ImageData | HTMLCanvasElement | OffscreenCanvas | ImageBitmap | HTMLImageElement;
  type Align = "left" | "center" | "right" | "justifyLeft" | "justifyCenter" | "justifyRight" | "justifyAll";

  interface TextStyle {
    /** The font's id, as typer.fonts.list() gives it. Changed with layer.setFont. */
    font: string;
    family: string;
    /** In points. */
    size: number;
    /** "#rrggbb" */
    color: string;
    tracking: number;
    /** In points; null when the leading is Auto. */
    leading: number | null;
    align: Align;
  }

  interface LayerChanges {
    name?: string;
    visible?: boolean;
    /** 0 to 100 */
    opacity?: number;
    /** Photoshop's names, in lowercase: "normal", "multiply", "screen"… */
    blend?: string;
    /** Text layers only, as the next five. The lines apart by "\n". */
    text?: string;
    size?: number;
    color?: string;
    tracking?: number;
    leading?: number | "auto" | null;
    align?: Align;
  }

  interface Layer {
    /** A number, the same as long as the page is open. */
    readonly id: number;
    /** false once the layer is gone; anything else then throws an error. */
    readonly exists: boolean;
    readonly name: string;
    readonly kind: "pixels" | "text" | "group";
    readonly visible: boolean;
    readonly opacity: number;
    readonly blend: string;
    readonly locked: boolean;
    /** The group it is in, or null. */
    readonly parent: Layer | null;
    readonly bounds: Rect;
    /** A text layer's text, its lines apart by "\n"; null for another kind of layer. */
    readonly text: string | null;
    /** The style of a text layer's first letter; null for another kind of layer. */
    readonly style: TextStyle | null;
    /** Its pixels and where their corner is on the page; null when it is empty. */
    pixels(): { image: ImageData; left: number; top: number } | null;
    /** Pixel layers only. Throws when the layer is locked. */
    setPixels(image: Picture, where?: { left?: number; top?: number }): void;
    set(changes: LayerChanges): void;
    /** A text layer's font, by its id. false when TypeR Studio doesn't have that font. */
    setFont(font: string): Promise<boolean>;
    /** Chosen alone in the Layers panel, or with those that already are. */
    select(options?: { add?: boolean }): void;
    /** Pixels to the right and down. */
    move(dx: number, dy: number): void;
    remove(): void;
  }

  interface Page {
    readonly name: string;
    readonly width: number;
    readonly height: number;
    /** Pixels per inch. */
    readonly resolution: number;
    /** true when it is the page in front: only that one can be changed. */
    readonly active: boolean;
    /** Every layer, from the top of the Layers panel to its bottom. */
    readonly layers: Layer[];
    /** The layers chosen in the Layers panel. */
    readonly activeLayers: Layer[];
    layer(id: number): Layer | null;
    /** null without a selection. */
    readonly selection: Rect | null;
    /** The page as it looks. { text: false }: without its text layers. */
    pixels(options?: { text?: boolean }): { image: ImageData };
    addLayer(given?: { name?: string; image?: Picture; left?: number; top?: number }): Layer;
    /** (x, y) is where the first line starts. */
    addText(given: { text: string; x?: number; y?: number; size?: number; color?: string; tracking?: number; leading?: number | "auto"; align?: Align }): Layer;
    /** At least 4 pixels each way. */
    select(area: Rect): void;
    selectAll(): void;
    deselect(): void;
    /** Outside a command: several changes as one step of the history. */
    batch(name: string, changes: () => void): void;
  }

  type When = "document" | "layer" | "text" | "selection";
  type MenuName = "File" | "Edit" | "Image" | "Layer" | "Select" | "Filter" | "View" | "Window" | "Help";

  interface Command {
    /** Letters, digits, dashes, underscores; unique in the plugin. */
    id: string;
    /** What the menus show. */
    label: string;
    /** "Alt+Shift+U", "Shift+Cmd+K", "F6": Cmd is ⌘ on a Mac and Ctrl elsewhere. */
    keys?: string;
    /** Another menu than Plugins, by its English name. */
    menu?: MenuName;
    /** With `menu`: the English label of the row to come after. */
    after?: string;
    /** When the command can be used; greyed otherwise. */
    when?: When;
    /** A finer test, called often: it must be fast. */
    enabled?: () => boolean;
    /** Everything it changes on the page is one step of the history. */
    run: () => void | Promise<void>;
  }

  interface Panel {
    /** An empty <div>: put anything in it. */
    readonly element: HTMLDivElement;
    readonly visible: boolean;
    show(): void;
    hide(): void;
  }

  interface Tool {
    id: string;
    /** Its name, on its button and in the Plugins menu. */
    label: string;
    keys?: string;
    /** What is inside a 24 × 24 <svg>, drawn with strokes. */
    icon?: string;
    /** Any CSS cursor. */
    cursor?: string;
    /** `point` is in the page's pixels, whatever the zoom, and can be outside the page. */
    down?: (point: Point, event: PointerEvent) => void;
    move?: (point: Point, event: PointerEvent) => void;
    up?: (point: Point, event: PointerEvent, cancelled: boolean) => void;
    /** The pointer moves over the page, not pressed. */
    hover?: (point: Point, event: PointerEvent) => void;
    /** Fill the options bar, above the page. */
    options?: (bar: HTMLDivElement) => void;
    selected?: () => void;
    deselected?: () => void;
  }

  interface ToolHandle {
    /** true while it is the tool in hand. */
    readonly active: boolean;
    select(): void;
    /** Draws its options again. */
    refresh(): void;
  }

  type Opened = Picture | Blob | { name?: string; image: Picture | Blob; resolution?: number };

  interface Format {
    id: string;
    /** What the Open and Save windows call it. */
    name: string;
    /** Without the dot: ["cbz"] */
    extensions: string[];
    /** The menu row's text when "Export as <name>…" doesn't suit. */
    label?: string;
    keys?: string;
    /** A file was opened or dropped: each picture given opens as a page. */
    open?: (file: File) => Opened | Opened[] | Promise<Opened | Opened[]>;
    /** File > Export as…: the file made from the page in front. */
    save?: (page: Page) => Blob | Uint8Array | ArrayBuffer | string | Promise<Blob | Uint8Array | ArrayBuffer | string>;
  }

  interface Field {
    id: string;
    label?: string;
    type?: "text" | "number" | "checkbox" | "range" | "color";
    value?: string | number | boolean;
    min?: number;
    max?: number;
    step?: number;
    placeholder?: string;
    /** A list to choose from: [value, label] pairs. */
    options?: Array<[string | number, string] | string>;
  }

  /** Numbers come back as numbers, checkboxes as true or false, the rest as text. */
  type Values = Record<string, any>;

  interface Api {
    /** The version of this API: 1. */
    readonly api: number;
    readonly plugin: { readonly id: string; readonly name: string; readonly version: string };
    /** The language of TypeR Studio's interface: "en", "fr", "ja"… */
    readonly language: string;
    readonly platform: "web" | "desktop";
    readonly mac: boolean;
    /** A text of the plugin's in the user's language (locales/<language>.json). */
    t(text: string, values?: Record<string, string | number>): string;

    commands: {
      add(command: Command): { remove(): void };
      /** A command of this plugin by its id, or one of TypeR Studio's: "Layer:Merge Down". */
      run(id: string): boolean;
      list(): string[];
    };
    panels: {
      add(panel: { id: string; title: string; width?: number; height?: number; keys?: string }): Panel;
    };
    tools: {
      add(tool: Tool): ToolHandle;
    };
    formats: {
      add(format: Format): void;
    };
    ui: {
      toast(text: string, options?: { long?: boolean }): void;
      alert(text: string | { title?: string; text: string }): Promise<void>;
      confirm(question: string | { title?: string; text: string; ok?: string; cancel?: string }): Promise<boolean>;
      /** The fields' values by their ids, or null when the user cancelled. */
      dialog(given: { title?: string; text?: string; fields?: Field[]; ok?: string; cancel?: string }): Promise<Values | null>;
      /** TypeR Studio shows it is busy, until working(null). */
      working(text: string | null): void;
      /** Long work that blocks nothing. */
      task(text: string): { say(text: string): void; done(): void };
      /** CSS, there while the plugin runs. */
      style(css: string): void;
    };
    settings: {
      /** Once, when the plugin starts. `value` is what a setting is until the user changes it. */
      add(fields: Field[], changed?: (values: Values) => void): void;
      get(id: string): any;
      set(id: string, value: any): void;
      /** Opens the dialog; true when the user saved. */
      show(): Promise<boolean>;
    };
    /** Kept on the user's device, from one session to the next. Anything JSON can hold. */
    storage: {
      get<T = any>(key: string, otherwise?: T): T;
      set(key: string, value: any): boolean;
      remove(key: string): void;
    };
    /** The plugin's own files. */
    files: {
      list(): string[];
      has(path: string): boolean;
      blob(path: string): Promise<Blob>;
      text(path: string): Promise<string>;
      json<T = any>(path: string): Promise<T>;
      bytes(path: string): Promise<Uint8Array>;
      /** An address for an <img>, a font, a worker. */
      url(path: string): string;
    };
    fonts: {
      list(): Array<{ id: string; name: string; family: string; style: string }>;
    };
    /** Another script of the plugin, run like main.js: what it returns is the answer. */
    load<T = any>(path: string): Promise<T>;
    /** "document": another page is in front. "change": the page changed. "selection", "save". */
    on(event: "document" | "change" | "selection" | "save", listener: () => void): () => void;
    /** What to undo when the plugin stops, that `typer` didn't add itself. */
    onUnload(undo: () => void): void;
    /** The page in front, or null. */
    readonly document: Page | null;
    readonly documents: Page[];
    /** TypeR Studio's own parts. Nothing there is promised to stay the same. */
    internals: { readonly App: any; readonly Photoshop: any };
  }
}

declare const typer: Typer.Api;
