import { div } from "gpui-kit";
import { spaces, settings } from "herdr";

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
    return el.on_mouse_down("left", event => { this.current = { kind, id, over: null, hit: false, start: event?.position ?? null }; })
      .on_mouse_move(this.hover(target))
      .when(this.current?.kind === kind && this.current.id === id && this.current.over != null, el => el.opacity(0.5));
  }

  // Whether the pointer has left the press far enough to be a drag rather than a click.
  moved() {
    const drag = this.current;
    return Boolean(drag?.start && drag.at) && Math.hypot(drag.at.x - drag.start.x, drag.at.y - drag.start.y) >= 4;
  }

  // Wraps a column so a drag over it draws `ghost()` (the dragged item's name) beside the pointer.
  frame(id, column, ghost) {
    // Pointer positions are screen pixels; lengths a mod writes are zoomed.
    const zoom = Number(settings().zoom) || 1, drag = this.current;
    return div().id(id).relative().size_full().min_h(0).child(column)
      .on_mouse_move((event, cx) => {
        const drag = this.current;
        if (!drag || event?.pressed_button !== "left" || !event.position || !event.bounds) return;
        drag.at = event.position;
        drag.box = event.bounds;
        if (this.moved()) cx.notify();
      })
      // Above the pointer, so it never sits under the hovered row's tooltip.
      .when(this.moved(), el => el.cursor_grabbing().child(ghost().absolute()
        .left((drag.at.x - drag.box.x) / zoom + 14).top((drag.at.y - drag.box.y) / zoom - 44)));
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
