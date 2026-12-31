// React Hook Form: which fields a form has, what fills them in, and the code that gets them.
//
// `register("title")`, `errors.title` and the `data.title` in `handleSubmit(save)` are joined by the form they came from
// and a name in quotes. The form can come from far away: `const { register } = useForm()`, `<Input register={register} />`
// in one file and `register(id)` in another, or `useFormContext()` below a `<Form {...form}>`. So each of them is followed
// back to its own `useForm()`. When that goes through a component, every place that shows the component is one *way* to
// get there, and the name is read along the same way: this `<Input id="title">` with this form.

const METHODS =
  /^(register|watch|getValues|setValue|resetField|reset|handleSubmit|useWatch|useController|useFieldArray|useForm)$/;
const ADDS_ROW = /^(append|prepend|insert|update|replace)$/;
const SAME_FUNCTION = /^(useCallback|useMemo|memo)$/;
const GOES_THROUGH = /^(map|flatMap|forEach|filter|find|some|every)$/;
const MAX_DEPTH = 25; // steps back to where a value comes from
const MAX_WAY = 5; // components and functions on one way
const MAX_USES = 60; // places that use one of them

export function openHookForm(ts, code, known, componentOf) {
  const { checker, label } = code;
  let index = null; // { fields, readers, puts }
  let providers = null; // context -> what is shared through it
  let given = null; // function -> the calls that run it because it was passed in
  let missing = null; // the function whose use has to be known to go on

  return {
    isUsed: code.ourSources().some((source) => /["']react-hook-form["']/.test(source.text)),
    fields: () => all().fields,
    // The fields that something in *n* names, not counting what is shown inside a tag.
    namedIn: (n) => all().fields.filter(({ at }) => isInside(at, n)),
    readers: (form, path) => all().readers.flatMap((reader) => meets(reader, form, path)),
    // The inputs of a field.
    shownBy: (form, path) =>
      all().fields.filter((f) => f.isInput && isSame(f.form, form) && f.name && part(path, f.name) !== null),
    // What a call or a changed input puts in a form: [{ form, name, way, at }], from the argument *at*.
    putsOf: (call) => all().puts.get(call) || [],
    isUseForm,
  };

  function all() {
    return (index ??= build());
  }

  // The same `useForm()`. When a hook of ours makes the form from what it is given, each call of it is another form.
  function isSame(a, b) {
    return a.at === b.at && (a.by === b.by || !a.by || !b.by);
  }

  // The part of a value called *name* that changed when *path* of the form did: [] for all of it, null for none.
  function part(path, name) {
    for (let i = 0; i < Math.min(path.length, name.length); i++)
      if (path[i] !== name[i] && !(isItem(path[i]) && isItem(name[i]) && (path[i] === "[]" || name[i] === "[]")))
        return null;
    return path.slice(name.length);
  }

  function isItem(step) {
    return step === "[]" || /^#\d+$/.test(step);
  }

  function meets(reader, form, path) {
    if (!isSame(reader.form, form)) return [];
    const inner = part(path, reader.name || []);
    return inner ? [{ ...reader, path: [...(reader.into || []), ...inner] }] : [];
  }

  function isInside(at, n) {
    if (at.getSourceFile() !== n.getSourceFile() || at.pos < n.pos || at.end > n.end) return false;
    for (let up = at; up !== n; up = up.parent)
      if (!up || ts.isFunctionLike(up) || (ts.isJsxElement(up.parent) && up !== up.parent.openingElement)) return false;
    return true;
  }

  // ---- Every use of a form ----

  function build() {
    const found = { fields: [], readers: [], puts: new Map() };
    const put = (call, more) => found.puts.set(call, [...(found.puts.get(call) || []), more]);
    for (const source of code.ourSources())
      (function look(n) {
        if (ts.isCallExpression(n)) onCall(n, found, put);
        else if (ts.isJsxOpeningLikeElement(n)) onTag(n, found, put);
        else if (ts.isIdentifier(n) && n.text === "errors") onErrors(n, found);
        ts.forEachChild(n, look);
      })(source);
    return found;
  }

  function onCall(n, found, put) {
    const method = methodOf(n);
    if (!method) return;
    const [first, second] = n.arguments;
    const option = (name) => optionOf(first, name);
    if (method === "useForm") {
      if (isUseForm(n)) put(n, { form: { at: n }, name: [], way: [] });
      return;
    }
    if (/^use(Watch|Controller|FieldArray)$/.test(method)) {
      if (!isLibrary(n.expression)) return;
      const control = option("control");
      const name = option("name");
      for (const { form, name: field, at, way } of joined(n, control, "control", name)) {
        if (method === "useWatch") reads(found, form, field, n, [], way);
        if (method === "useWatch" || !field) continue;
        const isRows = method === "useFieldArray";
        found.fields.push({ form, name: field, at, isInput: true });
        found.readers.push({ form, name: field, at: n, into: isRows ? ["fields"] : ["field", "value"], way });
        for (const call of isRows ? callsMadeBy(n, ADDS_ROW) : callsMadeBy(n, /^onChange$/)) {
          const adds = isRows && nameCalled(call);
          const isWhole = !isRows || adds === "replace";
          put(call, {
            form,
            name: isWhole ? field : [...field, "[]"],
            way,
            at: /^(insert|update)$/.test(adds) ? 1 : 0,
          });
        }
      }
      return;
    }
    if (method === "handleSubmit") {
      for (const { result } of ways((way) => formsOf(n.expression, way, method)))
        for (const form of result) found.readers.push({ form, name: null, at: n, isSubmit: true, way: [] });
      return;
    }
    const isAll = method === "reset" || !first || ts.isFunctionLike(first);
    if (isAll) {
      for (const { way, result } of ways((way) => formsOf(n.expression, way, method)))
        for (const form of result) {
          if (method === "reset") put(n, { form, name: [], way });
          else if (/^(watch|getValues)$/.test(method)) reads(found, form, null, n, [], way);
        }
      return;
    }
    const names = ts.isArrayLiteralExpression(first) ? [...first.elements] : [first];
    names.forEach((given, i) => {
      for (const { form, name, at, way } of joined(n, n.expression, method, given)) {
        if (!name) continue;
        if (/^(watch|getValues)$/.test(method)) reads(found, form, name, n, names[0] === first ? [] : [`#${i}`], way);
        else if (/^(register|setValue)$/.test(method))
          found.fields.push({ form, name, at, isInput: method === "register" });
        if (method === "setValue" && second) put(n, { form, name, way, at: 1 });
        // `<input defaultValue={title} {...register("title")} />`
        const spread = method === "register" && ts.isJsxSpreadAttribute(n.parent) && n.parent;
        for (const p of spread ? spread.parent.properties : [])
          if (ts.isJsxAttribute(p) && /^default(Value|Checked)$/.test(p.name.getText())) put(p, { form, name, way });
      }
    });
  }

  function reads(found, form, name, at, into, way) {
    const callback = !name && at.arguments[0];
    if (callback && ts.isFunctionLike(callback)) found.readers.push({ form, name, at, callback, way });
    else found.readers.push({ form, name, at, into, way });
  }

  // `<FormField control={form.control} name="title" render={({ field }) => ...} />`
  function onTag(tag, found, put) {
    const [control, name] = [attributeOf(tag, "control"), attributeOf(tag, "name")];
    if (!name || (!control && !/^(Controller|FormField)$/.test(tag.tagName.getText()))) return;
    for (const { form, name: field, at, way } of joined(tag, control, "control", name)) {
      if (!field) continue;
      found.fields.push({ form, name: field, at, isInput: true });
      const render = attributeOf(tag, "render") || (ts.isJsxElement(tag.parent) && functionIn(tag.parent));
      const { fn } = render ? known.target(render) : {};
      const [shown] = fn?.parameters || [];
      if (!shown) continue;
      (function look(n) {
        if (ts.isPropertyAccessExpression(n) || ts.isIdentifier(n)) {
          const [{ n: from, path } = {}] = resolve(n, [], []);
          if (from === tag && path[0] === "field") {
            if (path[1] === "value" && path.length === 2 && !ts.isBindingElement(n.parent))
              return void found.readers.push({ form, name: field, at: n, way });
            if (path[1] === "onChange" && ts.isCallExpression(n.parent) && n.parent.expression === n)
              put(n.parent, { form, name: field, way });
          }
          if (ts.isIdentifier(n)) return;
        }
        ts.forEachChild(n, look);
      })(fn.body);
    }
  }

  function functionIn(element) {
    const inner = element.children.find((child) => ts.isJsxExpression(child) && child.expression);
    return inner && ts.isFunctionLike(inner.expression) ? inner.expression : null;
  }

  // `errors.title` and `errors[id]`
  function onErrors(n, found) {
    let top = n;
    if (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) top = n.parent;
    const next = top.parent;
    const isRead =
      (ts.isPropertyAccessExpression(next) || ts.isElementAccessExpression(next)) && next.expression === top;
    if (!isRead) return;
    for (const { way, result } of ways((way) => {
      const forms = originsOf(top, [], way).filter(({ path }) => path.join() === "formState,errors");
      if (!forms.length) return [];
      const names = ts.isPropertyAccessExpression(next)
        ? [{ name: [label(next.name)], at: next.name }]
        : namesOf(next.argumentExpression, way);
      return forms.flatMap(({ form }) => names.map(({ name }) => ({ form, name })));
    }))
      for (const { form, name } of result) found.readers.push({ form, name, at: top, into: name, isError: true, way });
  }

  // The method that a call runs, by the name it has on the form: `reg("title")` after `const { register: reg } = form`.
  function methodOf(call) {
    const callee = ts.skipOuterExpressions(call.expression);
    if (ts.isPropertyAccessExpression(callee)) return METHODS.test(label(callee.name)) ? label(callee.name) : null;
    if (!ts.isIdentifier(callee)) return null;
    const d = declarationOf(callee);
    const name = d && ts.isBindingElement(d) && d.propertyName ? label(d.propertyName) : callee.text;
    return METHODS.test(name) ? name : null;
  }

  // Each form that *from* belongs to, with the field *name* says. Without *from* it is the form in the context.
  function joined(at, from, method, name) {
    if (!name && from === null) return [];
    return ways((way) => {
      const forms = from ? formsOf(from, way, method) : inContext(at, [], way).map(({ form }) => form);
      if (!forms.length) return [];
      const names = name ? namesOf(name, way) : [{ name: null }];
      return forms.flatMap((form) => names.map((n) => ({ form, ...n })));
    }).flatMap(({ way, result }) => result.map((one) => ({ ...one, way })));
  }

  function formsOf(n, way, method) {
    return originsOf(n, [], way)
      .filter(({ path }) => path.length === 1 && path[0] === method)
      .map(({ form }) => form);
  }

  // `append` for `addRow(...)` after `const { append: addRow } = useFieldArray(...)`.
  function nameCalled(call) {
    return resolve(call.expression, [], [])[0]?.path.at(-1);
  }

  // The calls of what a hook gives: `append(...)` after `const { append } = useFieldArray(...)`.
  function callsMadeBy(hook, wanted) {
    const around = ts.findAncestor(hook, ts.isFunctionLike) || hook.getSourceFile();
    const calls = [];
    (function look(n) {
      if (ts.isCallExpression(n)) {
        const callee = ts.skipOuterExpressions(n.expression);
        const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
        if (ts.isIdentifier(name)) {
          const [{ n: from, path } = {}] = resolve(callee, [], []);
          if (from === hook && wanted.test(path.at(-1))) calls.push(n);
        }
      }
      ts.forEachChild(n, look);
    })(around);
    missing = null;
    return calls;
  }

  // ---- Names ----

  // What *n* says a field is called: [{ name: ["items", "[]", "price"], at }]
  function namesOf(n, way) {
    return resolve(n, [], way).flatMap(({ n: at, path }) => {
      if (path.length) return [];
      if (ts.isStringLiteralLike(at)) return [{ name: stepsOf(at.text), at }];
      if (ts.isTemplateExpression(at)) {
        const text = at.head.text + at.templateSpans.map((s) => textOf(s.expression, way) + s.literal.text).join("");
        return text.includes("\0") ? [] : [{ name: stepsOf(text), at }];
      }
      const type = checker.getTypeAtLocation(at);
      return type.isStringLiteral() ? [{ name: stepsOf(type.value), at }] : [];
    });
  }

  function stepsOf(text) {
    return text
      .split(/[.[\]]+/)
      .filter(Boolean)
      .map((step) => (step === "*" ? "[]" : /^\d+$/.test(step) ? `#${step}` : step));
  }

  // One part of `items.${index}.price`: a number is any row, and text has to be known.
  function textOf(n, way) {
    if (resolve(n, [], way).some(({ n: from }) => isPosition(from))) return "*";
    const known = namesOf(n, way);
    if (known.length === 1)
      return known[0].name.map((step) => (step === "[]" ? "*" : step.replace(/^#/, ""))).join(".");
    const { flags } = checker.getTypeAtLocation(n);
    return flags & ts.TypeFlags.NumberLike ? "*" : "\0";
  }

  // `index` in `rows.map((row, index) => ...)`
  function isPosition(n) {
    const d = ts.isIdentifier(n) && declarationOf(n);
    if (!d || !ts.isParameter(d) || d.parent.parameters[1] !== d) return false;
    const call = d.parent.parent;
    return ts.isCallExpression(call) && call.arguments[0] === d.parent && GOES_THROUGH.test(calledName(call));
  }

  // ---- Where a value comes from ----

  // What *ask* finds, for each way to get to the code it looks at.
  function ways(ask, way = []) {
    missing = null;
    const result = way.every(isPossible(way)) && !missing ? ask(way) : [];
    const fn = missing;
    missing = null;
    if (!fn) return result.length ? [{ way, result }] : [];
    if (way.length >= MAX_WAY || way.some((step) => step.fn === fn)) return [];
    return usesOf(fn)
      .slice(0, MAX_USES)
      .flatMap((at) => ways(ask, [...way, { fn, at }]));
  }

  // `onChange("title")` only runs *fn* where the component around it was given that function.
  function isPossible(way) {
    return ({ fn, at }) => {
      if (!ts.isCallExpression(at) || known.target(at.expression).fn === fn) return true;
      const runs = resolve(at.expression, [], way);
      return missing || runs.some(({ n, path }) => !path.length && (n === fn || known.target(n).fn === fn));
    };
  }

  function usesOf(fn) {
    if (!given) {
      given = new Map();
      for (const source of code.ourSources())
        (function look(n) {
          if (ts.isCallExpression(n) && n.arguments.length && isMaybeGiven(n) && known.target(n.expression).by)
            for (const { target } of known.giversOf(n.expression))
              if (target.fn) given.set(target.fn, [...(given.get(target.fn) || []), n]);
          ts.forEachChild(n, look);
        })(source);
    }
    return [...new Set([...known.usesOf(fn).map(({ at }) => at), ...(given.get(fn) || [])])];
  }

  // Whether a call can run something that was passed in: not when it has an import or a function of its own as its name.
  function isMaybeGiven(call) {
    let root = ts.skipOuterExpressions(call.expression);
    while (ts.isPropertyAccessExpression(root)) root = ts.skipOuterExpressions(root.expression);
    const d = ts.isIdentifier(root) && checker.getSymbolAtLocation(root)?.declarations?.[0];
    return Boolean(d) && (ts.isParameter(d) || ts.isBindingElement(d) || ts.isVariableDeclaration(d)) && !isTopLevel(d);
  }

  function isTopLevel(d) {
    return ts.isVariableDeclaration(d) && ts.isSourceFile(d.parent.parent.parent);
  }

  // The forms that *path* of *n* is a part of: [{ form, path }], with ["register"] for its `register`.
  function originsOf(n, path, way) {
    return resolve(n, path, way).flatMap((from) => formAt(from, way));
  }

  function formAt({ n, path, by }, way) {
    if (ts.isJsxOpeningLikeElement(n)) {
      // `render={({ formState }) => ...}`
      const control = attributeOf(n, "control");
      if (path[0] !== "formState") return [];
      const forms = control ? originsOf(control, [], way) : inContext(n, [], way);
      return forms.map(({ form }) => ({ form, path }));
    }
    return isUseForm(n) ? [{ form: { at: n, by }, path }] : [];
  }

  // The expressions *n* can stand for, going back through names, props, fields and our own functions, each with the
  // *path* still to take from it.
  function resolve(n, path, way, depth = 0) {
    if (!n || depth > MAX_DEPTH) return [];
    n = ts.skipOuterExpressions(n);
    if (ts.isAwaitExpression(n)) n = ts.skipOuterExpressions(n.expression);
    const next = (m, rest) => resolve(m, rest, way, depth + 1);
    if (ts.isPropertyAccessExpression(n)) return next(n.expression, [label(n.name), ...path]);
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression))
      return next(n.expression, [n.argumentExpression.text, ...path]);
    if (ts.isConditionalExpression(n)) return [...next(n.whenTrue, path), ...next(n.whenFalse, path)];
    if (ts.isBinaryExpression(n) && /^(\|\||\?\?)$/.test(n.operatorToken.getText()))
      return [...next(n.left, path), ...next(n.right, path)];
    if (ts.isObjectLiteralExpression(n) && path.length) return inObject(n, path, next);
    if (ts.isCallExpression(n)) return fromCall(n, path, way, next);
    if (!ts.isIdentifier(n)) return [{ n, path }];
    const d = declarationOf(n);
    if (!d) return [];
    if (ts.isVariableDeclaration(d)) return d.initializer ? next(d.initializer, path) : [];
    if (ts.isParameter(d)) return fromParameter(d, path, way, next);
    if (!ts.isBindingElement(d)) return ts.isFunctionLike(d) ? [{ n: d, path }] : [];
    const steps = [];
    let up = d;
    while (ts.isBindingElement(up)) {
      const at = up.parent.elements.indexOf(up);
      if (!up.dotDotDotToken) steps.unshift(ts.isArrayBindingPattern(up.parent) ? `#${at}` : nameOf(up));
      up = up.parent.parent;
    }
    const inner = [...steps, ...path];
    const found = ts.isParameter(up) ? fromParameter(up, inner, way, next) : next(up.initializer, inner);
    return found.length || missing || !d.initializer ? found : next(d.initializer, path);
  }

  function nameOf(element) {
    return label(element.propertyName || element.name).replace(/^["']|["']$/g, "");
  }

  function inObject(n, [name, ...rest], next) {
    for (const p of [...n.properties].reverse()) {
      if (ts.isSpreadAssignment(p)) {
        const found = next(p.expression, [name, ...rest]);
        if (found.length) return found;
      } else if (p.name && label(p.name).replace(/^["']|["']$/g, "") === name) {
        if (ts.isShorthandPropertyAssignment(p)) return next(p.name, rest);
        return ts.isPropertyAssignment(p) ? next(p.initializer, rest) : [{ n: p, path: rest }];
      }
    }
    return [];
  }

  function fromCall(n, path, way, next) {
    if (isUseForm(n)) return [{ n, path }];
    const name = calledName(n);
    if (name === "useFormContext" && isLibrary(n.expression))
      return inContext(n, path, way).map((from) => ({ n: from.form.at, by: from.form.by, path: from.path }));
    if (name === "useFormState" && isLibrary(n.expression)) {
      const control = optionOf(n.arguments[0], "control");
      const forms = control ? originsOf(control, [], way) : inContext(n, [], way);
      return forms.map(({ form }) => ({ n: form.at, by: form.by, path: ["formState", ...path] }));
    }
    if (name === "useContext" && path.length) return providedTo(n.arguments[0]).flatMap((value) => next(value, path));
    if (SAME_FUNCTION.test(name)) {
      const [made] = n.arguments;
      const value = name === "useMemo" && made && ts.isFunctionLike(made) && !ts.isBlock(made.body) ? made.body : made;
      return next(value, path);
    }
    const { fn } = path.length ? known.target(n.expression) : {};
    if (!fn?.body || way.some((step) => step.fn === fn)) return [{ n, path }];
    const inner = [...way, { fn, at: n }];
    return returnsOf(fn)
      .flatMap((value) => resolve(value, path, inner, MAX_DEPTH / 2))
      .map((from) => ({ ...from, by: from.by || (isUseForm(from.n) && dependsOn(from.n, fn) ? n : undefined) }));
  }

  // What every `<Rows.Provider value={...}>` gives for the context *n*.
  function providedTo(n) {
    const context = n && ts.isIdentifier(n) && declarationOf(n);
    if (!context) return [];
    if (!providers) {
      providers = new Map();
      for (const source of code.ourSources())
        (function look(n) {
          if (ts.isJsxOpeningLikeElement(n) && !/^[a-z]/.test(n.tagName.getText())) {
            const value = attributeOf(n, "value");
            const isPart = ts.isPropertyAccessExpression(n.tagName) && n.tagName.name.text === "Provider";
            const owner = isPart ? n.tagName.expression : n.tagName;
            const made = value && ts.isIdentifier(owner) && declarationOf(owner);
            if (made) providers.set(made, [...(providers.get(made) || []), value]);
          }
          ts.forEachChild(n, look);
        })(source);
    }
    return providers.get(context) || [];
  }

  // Whether the options of a `useForm()` in *fn* are made from what *fn* is given.
  function dependsOn(call, fn) {
    const own = new Set(fn.parameters);
    const isGiven = (n) => {
      const d = ts.isIdentifier(n) && declarationOf(n);
      return Boolean((d && own.has(ts.findAncestor(d, ts.isParameter))) || ts.forEachChild(n, isGiven));
    };
    return call.arguments.some(isGiven);
  }

  function returnsOf(fn) {
    if (!ts.isBlock(fn.body)) return [fn.body];
    const found = [];
    (function look(n) {
      if (ts.isReturnStatement(n) && n.expression) found.push(n.expression);
      else if (!ts.isFunctionLike(n)) ts.forEachChild(n, look);
    })(fn.body);
    return found;
  }

  // What was given for a parameter, at the place this way goes through.
  function fromParameter(parameter, path, way, next) {
    const fn = parameter.parent;
    const tag = renderedBy(fn);
    if (tag) return [{ n: tag, path }];
    const step = way.find((step) => step.fn === fn);
    if (!step) {
      // `row` and `index` in `rows.map((row, index) => ...)` are not given by code of ours.
      const isInline = ts.isCallExpression(fn.parent) && fn.parent.arguments[0] === fn;
      if (isInline && GOES_THROUGH.test(calledName(fn.parent))) return [{ n: parameter.name, path }];
      missing ??= fn;
      return [];
    }
    const at = fn.parameters.indexOf(parameter);
    if (!ts.isJsxOpeningLikeElement(step.at)) return next(step.at.arguments[at], path);
    if (at || !path.length) return at ? [] : [{ n: step.at, path }];
    return fromAttributes(step.at, path, next);
  }

  function fromAttributes(tag, [name, ...rest], next) {
    for (const p of [...tag.attributes.properties].reverse()) {
      if (ts.isJsxSpreadAttribute(p)) {
        const found = next(p.expression, [name, ...rest]);
        if (found.length || missing) return found;
      } else if (label(p.name) === name) return next(valueIn(p), rest);
    }
    return [];
  }

  // The tag whose `render` *fn* is.
  function renderedBy(fn) {
    const holder = ts.isJsxExpression(fn.parent) && fn.parent.parent;
    const attribute = holder && ts.isJsxAttribute(holder) && holder.name.getText() === "render" && holder;
    return attribute ? attribute.parent.parent : null;
  }

  // The form that a `<Form {...form}>` or `<FormProvider {...form}>` around *n* shares with everything inside it.
  function inContext(n, path, way) {
    for (let up = n.parent; up; up = up.parent) {
      if (ts.isJsxElement(up) && up.openingElement !== n) {
        const found = sharedBy(up.openingElement, path, way);
        if (found.length) return found;
      }
      if (!ts.isFunctionLike(up) || missing) continue;
      const step = way.find((step) => step.fn === up);
      // A component can show itself, so each use is gone out of once.
      if (step)
        return inContext(
          step.at,
          path,
          way.filter((other) => other !== step),
        );
      if (known.usesOf(up).length) {
        missing ??= up;
        return [];
      }
    }
    return [];
  }

  function sharedBy(tag, path, way, depth = 0) {
    for (const p of tag.attributes.properties) {
      if (!ts.isJsxSpreadAttribute(p)) continue;
      const found = originsOf(p.expression, path, way).filter((from) => from.path.length === path.length);
      if (found.length) return found;
    }
    // A component of ours with the provider inside, around its children.
    const component = depth < 3 && !/^[a-z]/.test(tag.tagName.getText()) && componentOf(tag.tagName);
    if (!component?.body || way.some((step) => step.fn === component)) return [];
    let found = [];
    (function look(n) {
      if (found.length) return;
      if (ts.isJsxElement(n) && /\bchildren\b/.test(n.getText()))
        found = sharedBy(n.openingElement, path, [...way, { fn: component, at: tag }], depth + 1);
      ts.forEachChild(n, look);
    })(component.body);
    return found;
  }

  // ---- Code ----

  function isUseForm(n) {
    return ts.isCallExpression(n) && calledName(n) === "useForm" && isLibrary(n.expression);
  }

  function calledName(call) {
    const callee = ts.skipOuterExpressions(call.expression);
    const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
    return ts.isIdentifier(name) ? name.text : "";
  }

  // Whether a name comes from React Hook Form: other libraries have a `useForm` as well.
  function isLibrary(callee) {
    let root = ts.skipOuterExpressions(callee);
    while (ts.isPropertyAccessExpression(root)) root = root.expression;
    const from = checker.getSymbolAtLocation(root)?.declarations?.[0];
    const line = from && ts.findAncestor(from, ts.isImportDeclaration);
    return Boolean(line) && /^react-hook-form\b/.test(line.moduleSpecifier.text);
  }

  function declarationOf(n) {
    let symbol =
      ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n
        ? checker.getShorthandAssignmentValueSymbol(n.parent)
        : checker.getSymbolAtLocation(n);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol?.valueDeclaration;
  }

  function attributeOf(tag, name) {
    const p = tag.attributes.properties.find((p) => ts.isJsxAttribute(p) && label(p.name) === name);
    return p ? valueIn(p) : null;
  }

  function valueIn(attribute) {
    const value = attribute.initializer;
    return value && ts.isJsxExpression(value) ? value.expression : value;
  }

  function optionOf(options, name) {
    const p =
      options &&
      ts.isObjectLiteralExpression(options) &&
      options.properties.find((p) => p.name && label(p.name) === name);
    return p ? (ts.isShorthandPropertyAssignment(p) ? p.name : p.initializer) : null;
  }
}
