// Which fields a form sends, and the code that gets them.
//
// The browser joins the two by a name in quotes: `<input name="title" />` in one place, `form.get("title")` in another.
// To tell which `title` is meant, start at each `<form>`. The fields are looked up inside it, down through our own
// components, where the name can be handed over: `<FormInput id="title" />` for an input with `name={id}`. What runs is
// its `action`, or the `new FormData(...)` in its `onSubmit`. When a component is given its fields or its action, each
// place that uses the component is a form of its own.

const FIELD_TAG = /^(input|select|textarea|button)$/;
const VALUES = ["value", "defaultValue", "checked", "defaultChecked"];
const HANDLERS = ["action", "onSubmit"];
const MAX_DEPTH = 8; // components inside each other
const MAX_USES = 30; // places that use the component a form is in
const MAX_NAMES = 8;

// A field: { names: [{ text, at }], prop, values, isSure, levels }.
//   prop    what the component around it must be given to know the name, while that is still open
//   values  what else it can be given that ends up in the field
//   levels  the tags from the input itself outwards, each with the attributes that carry the name or the value
export function openForms(ts, code, known, links) {
  const { checker, label, siteOf } = code;
  const inside = new Map(); // component -> what a form finds in it
  let index = null; // tag -> [{ form, field, level }]
  let all = null;

  return { forms, sentBy, sentWith, isFormData };

  function forms() {
    return (all ??= code.ourSources().flatMap(formsIn));
  }

  // The fields a tag takes part in, with the form of each.
  function sentBy(tag) {
    if (!index) {
      index = new Map();
      for (const form of forms())
        for (const field of form.fields)
          for (const level of field.levels)
            index.set(level.tag, [...(index.get(level.tag) || []), { form, field, level }]);
    }
    return index.get(tag) || [];
  }

  // The fields that *attribute* gives a value to. What a component is only handed is left to the place that hands it
  // over, since the same input can be part of other forms.
  function sentWith(attribute) {
    const name = label(attribute.name);
    return sentBy(attribute.parent.parent).filter(
      ({ field, level }) => level.values.has(name) && (level === field.levels.at(-1) || !level.handed.has(name)),
    );
  }

  function isFormData(n) {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(n));
    return type.symbol?.name === "FormData";
  }

  // ---- Forms ----

  function formsIn(source) {
    if (!/<form\b|<Form\b/i.test(source.text)) return [];
    const found = [];
    (function look(n) {
      if (ts.isJsxOpeningLikeElement(n) && isForm(n)) found.push(...finished(formAt(n)));
      ts.forEachChild(n, look);
    })(source);
    return found;
  }

  // `<form>`, or the `<Form>` of a library such as next/form.
  function isForm(tag) {
    const name = tag.tagName.getText();
    return name === "form" || (name === "Form" && !componentOf(tag) && attributeOf(tag, "action", null) !== null);
  }

  function formAt(tag) {
    const own = componentAround(tag);
    const within = childrenOf(tag, own);
    return {
      tag,
      own,
      fields: within.fields,
      takesChildren: within.takesChildren,
      handlers: [...HANDLERS.flatMap((kind) => handler(kind, attributeOf(tag, kind, own), own)), ...within.handlers],
    };
  }

  function handler(kind, given, own) {
    if (!given) return [];
    const prop = given.prop || propOf(given.value, own)?.name;
    return [prop ? { kind, prop, otherwise: given.otherwise } : { kind, value: given.value }];
  }

  // What runs, once the place *tag* that shows the component has filled in what it was still to be given.
  function filled(open, tag, own) {
    return open.prop ? handler(open.kind, attributeOf(tag, open.prop, own) || open.otherwise, own) : [open];
  }

  // Forms with nothing left open: what a component is given is filled in from each place that uses it.
  function finished(form, trail = []) {
    const isOpen = form.takesChildren || form.handlers.some((h) => h.prop) || form.fields.some((f) => f.prop);
    const uses = isOpen && form.own && !trail.includes(form.own) ? known.usesOf(form.own) : [];
    const shown = uses.filter(({ at }) => ts.isJsxOpeningLikeElement(at)).slice(0, MAX_USES);
    if (!shown.length || trail.length > MAX_DEPTH) return [closed(form)];
    return shown.flatMap(({ at }) => {
      const own = componentAround(at);
      const given = form.takesChildren ? childrenOf(at, own) : scan([], own);
      return finished(
        {
          tag: form.tag,
          own,
          fields: [...form.fields.map((field) => lifted(field, at, own)).filter(Boolean), ...given.fields],
          takesChildren: given.takesChildren,
          handlers: [...form.handlers.flatMap((h) => filled(h, at, own)), ...given.handlers],
        },
        [...trail, form.own],
      );
    });
  }

  function closed(form) {
    const fields = form.fields.filter((field) => field.names.length);
    let readers;
    return {
      tag: form.tag,
      fields,
      get readers() {
        return (readers ??= form.handlers.flatMap((h) => (h.value ? readersOf(h, form.tag) : [])));
      },
    };
  }

  // ---- Fields ----

  // The fields in *nodes*, code of the component *own*.
  function scan(nodes, own, depth = 0) {
    const found = { fields: [], handlers: [], takesChildren: false };
    const look = (n) => {
      if (ts.isJsxElement(n) && isForm(n.openingElement)) return;
      if (ts.isJsxOpeningLikeElement(n)) {
        const component = depth < MAX_DEPTH && componentOf(n);
        if (component) {
          const inner = scanned(component, depth + 1);
          found.fields.push(...inner.fields.map((field) => lifted(field, n, own)).filter(Boolean));
          found.handlers.push(...inner.handlers.flatMap((h) => filled(h, n, own)));
        } else {
          const field = fieldAt(n, own);
          if (field) found.fields.push(field);
          const given = attributeOf(n, "formAction", own);
          found.handlers.push(...handler("action", given, own));
        }
      }
      if (ts.isJsxExpression(n) && !ts.isJsxAttribute(n.parent) && n.expression)
        found.takesChildren ||= propOf(n.expression, own)?.name === "children";
      ts.forEachChild(n, look);
    };
    nodes.forEach(look);
    return found;
  }

  // What is between the start and the end of *tag*. For `<form {...props} />` that is what the component is given.
  function childrenOf(tag, own) {
    if (ts.isJsxElement(tag.parent) && tag.parent.openingElement === tag) return scan(tag.parent.children, own);
    const given = attributeOf(tag, "children", own);
    const found = scan(given?.value ? [given.value] : [], own);
    const isHandedOn = given?.prop || (given?.value && propOf(given.value, own)?.name) === "children";
    return { ...found, takesChildren: found.takesChildren || Boolean(isHandedOn) };
  }

  function scanned(component, depth) {
    if (!inside.has(component)) {
      inside.set(component, { fields: [], handlers: [] }); // in case it shows itself
      inside.set(component, component.body ? scan([component.body], component, depth) : { fields: [], handlers: [] });
    }
    return inside.get(component);
  }

  // The field *tag* is: an input of the page, or something of a library that has a `name`.
  function fieldAt(tag, own) {
    const text = tag.tagName.getText();
    const isInput = FIELD_TAG.test(text);
    if (!isInput && /^[a-z]/.test(text)) return null;
    const level = { tag, names: new Set(["name"]), values: new Set(), handed: new Set() };
    const name = nameFrom(attributeOf(tag, "name", own), own);
    if (!name) return null;
    return { ...name, values: carried(VALUES, tag, own, level), isSure: isInput && name.isSure, levels: [level] };
  }

  // *field* of a component, as the place *tag* that shows the component fills it in.
  function lifted(field, tag, own) {
    const level = { tag, names: new Set(), values: new Set(), handed: new Set() };
    let name = { names: field.names, prop: null, isSure: field.isSure };
    if (field.prop) {
      const given = attributeOf(tag, field.prop, own);
      const filled = given ? nameFrom(given, own) : name;
      if (!filled) return null;
      level.names.add(field.prop);
      name = { ...filled, isSure: field.isSure && filled.isSure };
      if (!name.names.length && !name.prop) return null;
    }
    return { ...name, values: carried(field.values, tag, own, level), levels: [...field.levels, level] };
  }

  // Which attributes of *tag* fill in *wanted*, and what the component around it is given for that in turn.
  function carried(wanted, tag, own, level) {
    const open = new Set();
    for (const name of wanted) {
      let given = attributeOf(tag, name, own);
      if (given?.prop) {
        open.add(given.prop);
        given = given.otherwise;
      }
      if (!given) continue;
      level.values.add(name);
      for (const prop of propsIn(given.value, own)) {
        level.handed.add(name);
        open.add(prop);
      }
    }
    return [...open];
  }

  // What *value* says a field is called. A name that has to be given can have one to fall back on.
  function nameFrom(given, own) {
    if (!given) return null;
    if (given.prop) {
      const { names } = nameFrom(given.otherwise, own) || { names: [] };
      return { names, prop: given.prop, isSure: true };
    }
    const value = ts.skipOuterExpressions(given.value);
    if (ts.isStringLiteralLike(value)) return { names: [{ text: value.text, at: value }], prop: null, isSure: true };
    if (ts.isBinaryExpression(value) && isOr(value)) {
      const [first, second] = [value.left, value.right].map((part) => nameFrom({ value: part }, own));
      return first && { ...first, names: [...first.names, ...(second?.names || [])] };
    }
    const prop = propOf(value, own);
    if (prop) {
      const usual = prop.byDefault && nameFrom({ value: prop.byDefault }, null);
      return { names: usual?.names || [], prop: prop.name, isSure: true };
    }
    const type = checker.getTypeAtLocation(value);
    const types = type.isUnion() ? type.types : [type];
    if (types.length > MAX_NAMES || !types.every((t) => t.isStringLiteral())) return null;
    return { names: types.map((t) => ({ text: t.value, at: value })), prop: null, isSure: types.length === 1 };
  }

  function isOr(n) {
    return [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(n.operatorToken.kind);
  }

  // ---- What is given to a tag ----

  // {value} for the code an attribute is given, or null. {prop} when it can come with `{...props}`, and {otherwise} when
  // the tag has the attribute too, for when it does not.
  function attributeOf(tag, name, own) {
    let isSpread = false;
    for (const p of [...tag.attributes.properties].reverse()) {
      if (ts.isJsxSpreadAttribute(p)) {
        isSpread ||= isRest(ts.skipOuterExpressions(p.expression), name, own);
      } else if (label(p.name) === name) {
        const value = p.initializer && ts.isJsxExpression(p.initializer) ? p.initializer.expression : p.initializer;
        const given = value ? { value } : null;
        return isSpread ? { prop: name, otherwise: given } : given;
      }
    }
    return isSpread ? { prop: name, otherwise: null } : null;
  }

  // Whether *n* holds everything *own* is given, *name* included.
  function isRest(n, name, own) {
    const d = own && ts.isIdentifier(n) && checker.getSymbolAtLocation(n)?.valueDeclaration;
    if (!d) return false;
    if (ts.isParameter(d)) return d.parent === own && d === own.parameters[0];
    if (!ts.isBindingElement(d) || !d.dotDotDotToken || !isTaken(d, own)) return false;
    return !d.parent.elements.some((e) => e !== d && label(e.propertyName || e.name) === name);
  }

  // Taken out of the first parameter: `({ id, ...props }) =>`, or `const { id } = props` in its body.
  function isTaken(d, own) {
    const holder = d.parent.parent;
    if (ts.isParameter(holder)) return holder === own.parameters[0];
    const from = ts.isVariableDeclaration(holder) && holder.initializer;
    const whole = from && ts.isIdentifier(from) && checker.getSymbolAtLocation(from)?.valueDeclaration;
    return Boolean(whole) && ts.isParameter(whole) && whole === own.parameters[0];
  }

  // {name, byDefault} when *n* is something the component *own* is given: `id`, or `props.id`.
  function propOf(n, own) {
    n = ts.skipOuterExpressions(n);
    if (!own) return null;
    if (ts.isPropertyAccessExpression(n))
      return isRest(n.expression, label(n.name), own) ? { name: label(n.name) } : null;
    const d = ts.isIdentifier(n) && checker.getSymbolAtLocation(n)?.valueDeclaration;
    if (!d || !ts.isBindingElement(d) || d.dotDotDotToken || !isTaken(d, own)) return null;
    return { name: label(d.propertyName || d.name), byDefault: d.initializer };
  }

  function propsIn(value, own) {
    const found = new Set();
    (function look(n) {
      const prop = ts.isExpression(n) && propOf(n, own);
      if (prop) found.add(prop.name);
      else ts.forEachChild(n, look);
    })(value);
    return found;
  }

  function componentOf(tag) {
    return /^[a-z]/.test(tag.tagName.getText()) ? null : known.componentOf(tag.tagName);
  }

  // The component whose code *n* is in.
  function componentAround(n) {
    return ts.findAncestor(n.parent, (up) => ts.isFunctionLike(up) && isComponent(up)) || null;
  }

  function isComponent(fn) {
    const name = code.functionName(fn);
    return name ? /^[A-Z]/.test(label(name)) : isWrapped(fn);
  }

  // `forwardRef((props, ref) => ...)`
  function isWrapped(fn) {
    return ts.isCallExpression(fn.parent) && /(^|\.)(forwardRef|memo)$/.test(fn.parent.expression.getText());
  }

  // ---- What gets the fields ----

  // Each is {fn, ...} for a function that is given the form, {made} for a `new FormData(...)`, or {link} for a route.
  function readersOf({ kind, value }, tag) {
    if (kind === "onSubmit") return madeIn(value, tag);
    const text = ts.skipOuterExpressions(value);
    if (ts.isStringLiteralLike(text)) {
      const at = siteOf(value);
      return links
        .filter((link) => link.by === "form" && link.site.file === at.file && link.site.line === at.line)
        .map((link) => ({ link }));
    }
    const found = functionsOf(value);
    const hook = hookOf(value);
    return found.map((t) => ({ ...t, hook, value, sure: t.sure && found.length === 1 }));
  }

  function functionsOf(value) {
    const found = known.targets(value).filter((t) => t.fn);
    if (found.length) return found;
    return known
      .giversOf(value)
      .map(({ target }) => target)
      .filter((t) => t.fn);
  }

  // `new FormData(event.currentTarget)` in what runs on submit. With no form given it is a new, empty one.
  function madeIn(value, tag) {
    const found = [];
    for (const { fn, sure } of functionsOf(value))
      (function look(n) {
        if (ts.isNewExpression(n) && n.expression.getText() === "FormData" && n.arguments?.length)
          found.push({ made: n, sure });
        ts.forEachChild(n, look);
      })(fn);
    return found.filter(({ made }) => !isOther(made.arguments[0], tag));
  }

  // `ref.current` of another form.
  function isOther(n, tag) {
    n = ts.skipOuterExpressions(n);
    if (!ts.isPropertyAccessExpression(n) || label(n.name) !== "current") return false;
    const ref = attributeOf(tag, "ref", null);
    const of = (m) => ts.isIdentifier(m) && checker.getSymbolAtLocation(m);
    return Boolean(ref?.value && of(ref.value) && of(n.expression) && of(ref.value) !== of(n.expression));
  }

  // The `useActionState(...)` that gave the action, where its answer comes back.
  function hookOf(value) {
    const n = ts.skipOuterExpressions(value);
    const d = ts.isIdentifier(n) && checker.getSymbolAtLocation(n)?.valueDeclaration;
    const made = d && ts.isBindingElement(d) && ts.isArrayBindingPattern(d.parent) && d.parent.parent.initializer;
    return made && ts.isCallExpression(made) && known.actionHook(made) === "state" ? made : null;
  }
}
