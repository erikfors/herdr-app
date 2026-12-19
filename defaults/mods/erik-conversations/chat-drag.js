import { spaces } from "herdr";

// Where a drag over a row would land: its top quarter is before it, its bottom quarter after, the rest onto it.
export function zone(event, onto = true) {
  const y = event?.local_position?.y, height = event?.bounds?.height;
  if (typeof y !== "number" || !(height > 0)) return onto ? "onto" : "after";
  if (!onto) return y < height / 2 ? "before" : "after";
  return y < height / 4 ? "before" : y > height * 3 / 4 ? "after" : "onto";
}

// Drag and drop: a press arms a drag; moves name what is under the pointer (the innermost element
// claims a move, the column last); a release anywhere ends it.
export class DragDrop {
  constructor() {
    this.current = null;
  }

  // The drop target when the pointer is over this row, else null.
  over(kind, id) {
    const over = this.current?.over;
    return over?.kind === kind && over.id === id ? over : null;
  }

  source(el, kind, id, target) {
    return el.on_mouse_down("left", () => { this.current = { kind, id, over: null, hit: false }; })
      .on_mouse_move(this.hover(target))
      .when(this.current?.kind === kind && this.current.id === id && this.current.over != null, el => el.opacity(0.5));
  }

  hover(target) {
    return (event, cx) => {
      const drag = this.current;
      if (!drag || drag.hit || this.stale(event, cx)) return;
      let over = target(event);
      // A tab dragged over a chat row belongs to the row's tab wrapper.
      if (drag.kind === "group" && over?.kind === "chat") return;
      drag.hit = true;
      if (over && (over.kind === drag.kind && over.id === drag.id ||
          drag.kind === "space" && over.kind !== "space" || drag.kind === "group" && over.kind !== "group")) over = null;
      if (drag.kind === "space" && over) {
        const all = spaces(), from = all.find(s => s.id === drag.id), to = all.find(s => s.id === over.id);
        if ((from?.machine ?? null) !== (to?.machine ?? null)) over = null;
      }
      this.point(over, cx);
    };
  }

  backdrop(kind = null) {
    return (event, cx) => {
      const drag = this.current;
      if (!drag || this.stale(event, cx)) return;
      if (!drag.hit) this.point(kind && drag.kind === "chat" ? { kind } : null, cx);
      drag.hit = false;
    };
  }

  // A drag whose button came up outside the window ends at the next move.
  stale(event, cx) {
    if (!event || event.pressed_button === "left") return false;
    this.current = null;
    cx.notify();
    return true;
  }

  point(over, cx) {
    const was = this.current.over;
    if (was?.kind === over?.kind && was?.id === over?.id && was?.zone === over?.zone) return;
    this.current.over = over;
    cx.notify();
  }

  // Ends the drag; returns it when it has somewhere to drop, else null.
  end(cx) {
    const drag = this.current;
    if (!drag) return null;
    this.current = null;
    cx.notify();
    return drag.over ? drag : null;
  }
}
