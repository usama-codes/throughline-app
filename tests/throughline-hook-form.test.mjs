// React Hook Form: from where a field is named to the code that gets it, by way of the `useForm()` both came from.
import assert from "node:assert/strict";
import test from "node:test";
import { Repo as Base } from "./throughline-repo.mjs";

class Repo extends Base {
  constructor(files) {
    super();
    this.texts = files;
    for (const [path, text] of Object.entries(files)) this.file(path, text);
  }

  // "name: the line that gets it", for every field.
  joined() {
    const rows = this.engine()
      .hookFields()
      .map((x) => `${x.name}: ${this.shown(x.read)}`);
    return [...new Set(rows)].sort();
  }

  // The lines a change to this one reaches.
  reaches(path, text) {
    return this.engine()
      .ripple(path, this.line(path, text))
      .effects.map((x) => this.shown(x.site));
  }

  shown({ file, line }) {
    return this.texts[file].split("\n")[line - 1].trim();
  }
}

const IMPORT = `import { useForm } from "react-hook-form";\n`;

test("register, watch, getValues, errors and the submitted data are joined by name", () => {
  const repo = new Repo({
    "form.tsx": `${IMPORT}export function Form({ save }: { save: (t: string) => void }) {
  const { register, watch, getValues, handleSubmit, formState: { errors } } = useForm();
  const title = watch("title");
  const body = getValues("body");
  const submit = (data: { title: string; body: string }) => {
    save(data.title);
    save(data.body);
  };
  return (
    <form onSubmit={handleSubmit(submit)}>
      <input {...register("title")} />
      <p>{errors.title?.message}</p>
      <input {...register("body")} />
      <b>{title}</b>
      <i>{body}</i>
    </form>
  );
}
`,
  });
  assert.deepEqual(repo.joined(), [
    'body: const body = getValues("body");',
    "body: save(data.body);",
    "title: <p>{errors.title?.message}</p>",
    'title: const title = watch("title");',
    "title: save(data.title);",
  ]);
  const reached = repo.reaches("form.tsx", 'register("title")');
  assert.ok(reached.includes("save(data.title);"));
  assert.ok(!reached.includes("save(data.body);"));
});

test("Two forms with the same field names are kept apart", () => {
  const form = (name, use) => `${IMPORT}export function ${name}() {
  const { register, handleSubmit } = useForm();
  return (
    <form onSubmit={handleSubmit((data) => { ${use}(data.email); })}>
      <input {...register("email")} />
    </form>
  );
}
`;
  const repo = new Repo({ "in.tsx": form("SignIn", "signIn"), "up.tsx": form("SignUp", "signUp") });
  const reached = repo.reaches("in.tsx", 'register("email")').join("\n");
  assert.match(reached, /signIn\(data\.email\)/);
  assert.doesNotMatch(reached, /signUp/);
});

test("handleSubmit called inside another handler", () => {
  const repo = new Repo({
    "form.tsx": `${IMPORT}export function Form({ save }: { save: (x: string) => void }) {
  const { register, handleSubmit } = useForm();
  return (
    <form
      onSubmit={(e) => {
        handleSubmit((data) => {
          save(data.id);
        })(e);
      }}
    >
      <input {...register("id")} />
    </form>
  );
}
`,
  });
  assert.deepEqual(repo.joined(), ["id: save(data.id);"]);
});

test("A shared input is read along the way it was used: this name with this form", () => {
  const repo = new Repo({
    "input.tsx": `export function Input({ id, register, errors }: any) {
  return (
    <div>
      <input {...register(id)} />
      <p>{errors[id]?.message}</p>
    </div>
  );
}
`,
    "forms.tsx": `${IMPORT}import { Input } from "./input";
export function Login() {
  const { register, handleSubmit, formState: { errors } } = useForm();
  return (
    <form onSubmit={handleSubmit((data) => login(data.email))}>
      <Input id="email" register={register} errors={errors} />
    </form>
  );
}
export function Rename() {
  const { register, handleSubmit, formState: { errors } } = useForm();
  return (
    <form onSubmit={handleSubmit((data) => rename(data.name, data.email))}>
      <Input id="name" register={register} errors={errors} />
    </form>
  );
}
`,
  });
  assert.deepEqual(repo.joined(), [
    "email: <form onSubmit={handleSubmit((data) => login(data.email))}>",
    "email: <p>{errors[id]?.message}</p>",
    "name: <form onSubmit={handleSubmit((data) => rename(data.name, data.email))}>",
    "name: <p>{errors[id]?.message}</p>",
  ]);
});

test("Controller and FormField: the value in render and in the submitted data", () => {
  const repo = new Repo({
    "form.tsx": `import { useForm, Controller } from "react-hook-form";
export function Form() {
  const form = useForm();
  return (
    <form onSubmit={form.handleSubmit((values) => save(values.color))}>
      <Controller
        control={form.control}
        name="color"
        render={({ field }) => (
          <select value={field.value} onChange={(e) => field.onChange(e.target.value)} />
        )}
      />
    </form>
  );
}
`,
  });
  assert.deepEqual(repo.joined(), [
    "color: <form onSubmit={form.handleSubmit((values) => save(values.color))}>",
    "color: <select value={field.value} onChange={(e) => field.onChange(e.target.value)} />",
  ]);
});

test("useFormContext gets the form of the provider around it", () => {
  const repo = new Repo({
    "field.tsx": `import { useFormContext } from "react-hook-form";
export function CityField() {
  const { register } = useFormContext();
  return <input {...register("city")} />;
}
`,
    "form.tsx": `import { useForm, FormProvider } from "react-hook-form";
import { CityField } from "./field";
export function Form() {
  const methods = useForm();
  return (
    <FormProvider {...methods}>
      <form onSubmit={methods.handleSubmit((data) => move(data.city))}>
        <CityField />
      </form>
    </FormProvider>
  );
}
export function Other() {
  const methods = useForm();
  return <form onSubmit={methods.handleSubmit((data) => stay(data.city))} />;
}
`,
  });
  assert.deepEqual(repo.joined(), ["city: <form onSubmit={methods.handleSubmit((data) => move(data.city))}>"]);
});

test("A form shared through a context of the app's own", () => {
  const repo = new Repo({
    "context.ts": `import { createContext, useContext } from "react";
export const FormContext = createContext<any>(null);
export function useSteps() {
  const context = useContext(FormContext);
  if (!context) throw new Error("no form");
  return context;
}
`,
    "step.tsx": `import { useSteps } from "./context";
export function Step() {
  const { register } = useSteps();
  return <input {...register("plan")} />;
}
`,
    "form.tsx": `${IMPORT}import { FormContext } from "./context";
import { Step } from "./step";
export function Form() {
  const { register, watch } = useForm();
  const plan = watch("plan");
  return <FormContext.Provider value={{ register }}><Step />{plan}</FormContext.Provider>;
}
`,
  });
  assert.deepEqual(repo.joined(), ['plan: const plan = watch("plan");']);
});

test("A component that shows itself does not go round in circles", () => {
  const repo = new Repo({
    "tree.tsx": `import { useFormContext } from "react-hook-form";
export function Tree({ depth }: { depth: number }) {
  const { register } = useFormContext();
  return (
    <div>
      <input {...register("leaf")} />
      {depth > 0 && <Tree depth={depth - 1} />}
    </div>
  );
}
`,
    "form.tsx": `import { useForm, FormProvider } from "react-hook-form";
import { Tree } from "./tree";
export function Form() {
  const methods = useForm();
  const leaf = methods.watch("leaf");
  return (
    <FormProvider {...methods}>
      <Tree depth={3} />
      {leaf}
    </FormProvider>
  );
}
`,
  });
  assert.deepEqual(repo.joined(), ['leaf: const leaf = methods.watch("leaf");']);
});

test("Rows of useFieldArray: any row, and only the part that is read", () => {
  const repo = new Repo({
    "form.tsx": `import { useForm, useFieldArray } from "react-hook-form";
export function Form() {
  const { control, register, handleSubmit, formState: { errors } } = useForm();
  const { fields, append } = useFieldArray({ control, name: "items" });
  const submit = (data: any) => {
    data.items.forEach((item: any) => {
      charge(item.price);
      label(item.name);
    });
  };
  return (
    <form onSubmit={handleSubmit(submit)}>
      {fields.map((row, index) => (
        <div key={row.id}>
          <input {...register(\`items.\${index}.price\`)} />
          <input {...register(\`items.\${index}.name\`)} />
          <p>{errors.items?.[index]?.price?.message}</p>
        </div>
      ))}
      <button onClick={() => append({ price: 0, name: "" })} />
    </form>
  );
}
`,
  });
  const joined = repo.joined();
  assert.ok(joined.includes("items.[].price: <p>{errors.items?.[index]?.price?.message}</p>"));
  assert.ok(!joined.includes("items.[].name: <p>{errors.items?.[index]?.price?.message}</p>"));
  const reached = repo.reaches("form.tsx", "index}.price`)");
  assert.ok(reached.includes("charge(item.price);"));
  assert.ok(!reached.includes("label(item.name);"));
});

test("setValue, reset and defaultValues put a value in the form", () => {
  const repo = new Repo({
    "form.tsx": `${IMPORT}export function Form({ user }: { user: { name: string; age: number } }) {
  const start = user.name;
  const { register, setValue, reset, watch } = useForm({ defaultValues: { name: start } });
  const shown = watch("name");
  const years = watch("age");
  const clear = () => {
    const empty = "";
    reset({ name: empty });
  };
  const guess = () => {
    const age = 30;
    setValue("age", age);
  };
  return (
    <form>
      <input {...register("name")} />
      <input {...register("age")} />
      <p>{shown}</p>
      <b>{years}</b>
    </form>
  );
}
`,
  });
  for (const line of ["const start = user.name;", 'const empty = "";']) {
    const reached = repo.reaches("form.tsx", line);
    assert.ok(reached.includes('<input {...register("name")} />'), line);
    assert.ok(reached.includes("<p>{shown}</p>"), line);
    assert.ok(!reached.includes("<b>{years}</b>"), line);
  }
  const reached = repo.reaches("form.tsx", "const age = 30;");
  assert.ok(reached.includes("<b>{years}</b>"));
  assert.ok(!reached.includes("<p>{shown}</p>"));
});

test("A rule of a Zod schema reaches its own field, in the form and on the server", () => {
  const repo = new Repo({
    "rules.ts": `import { z } from "zod";
export const rules = z
  .object({
    name: z.string().min(3),
    age: z.number(),
  })
  .strict();
`,
    "form.tsx": `${IMPORT}import { zodResolver } from "@hookform/resolvers/zod";
import { rules } from "./rules";
export function Form() {
  const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(rules) });
  const submit = (data: any) => {
    save(data.name);
    save(data.age);
  };
  return (
    <form onSubmit={handleSubmit(submit)}>
      <input {...register("name")} />
      <p>{errors.name?.message}</p>
      <b>{errors.age?.message}</b>
    </form>
  );
}
`,
    "server.ts": `import { rules } from "./rules";
export function store(body: unknown) {
  const input = rules.parse(body);
  insert(input.name);
  insert(input.age);
}
export function check(body: unknown) {
  const result = rules.safeParse(body);
  if (!result.success) return;
  insert(result.data.name);
}
`,
  });
  const reached = repo.reaches("rules.ts", "name: z.string()");
  for (const line of [
    "save(data.name);",
    "<p>{errors.name?.message}</p>",
    "const input = rules.parse(body);",
    "insert(input.name);",
    "insert(result.data.name);",
    "if (!result.success) return;",
  ])
    assert.ok(reached.includes(line), line);
  for (const line of ["save(data.age);", "<b>{errors.age?.message}</b>", "insert(input.age);"])
    assert.ok(!reached.includes(line), line);
});

test("A state setter given as a prop: the value goes to that state", () => {
  const repo = new Repo({
    "search.tsx": `${IMPORT}export function Search({ onSearch }: { onSearch: (text: string) => void }) {
  const { register, handleSubmit } = useForm();
  return (
    <form onSubmit={handleSubmit((data) => onSearch(data.text))}>
      <input {...register("text")} />
    </form>
  );
}
`,
    "page.tsx": `import { useState } from "react";
import { Search } from "./search";
export function Page() {
  const [term, setTerm] = useState("");
  const [other, setOther] = useState("");
  return (
    <div>
      <Search onSearch={setTerm} />
      <p>{term}</p>
      <b>{other}</b>
    </div>
  );
}
`,
  });
  const reached = repo.reaches("search.tsx", 'register("text")');
  assert.ok(reached.includes("<p>{term}</p>"));
  assert.ok(!reached.includes("<b>{other}</b>"));
});

test("Methods under another name: a value moved from one form to another, and a row put in", () => {
  const repo = new Repo({
    "form.tsx": `import { useForm, useFieldArray } from "react-hook-form";
export function Form() {
  const { setValue: setOuter, watch: watchOuter } = useForm();
  const { register, handleSubmit, control, watch } = useForm();
  const { insert: addRow } = useFieldArray({ control, name: "rows" });
  const outer = watchOuter("id");
  const rows = watch("rows");
  const add = () => {
    const price = 5;
    addRow(0, { price });
  };
  return (
    <form onSubmit={handleSubmit((data) => setOuter("id", data.id, { shouldDirty: true }))}>
      <input {...register("id")} />
      <p>{outer}</p>
      <b>{rows[0].price}</b>
    </form>
  );
}
`,
  });
  assert.ok(repo.reaches("form.tsx", 'register("id")').includes("<p>{outer}</p>"));
  const reached = repo.reaches("form.tsx", "const price = 5;");
  assert.ok(reached.includes("<b>{rows[0].price}</b>"));
  assert.ok(!reached.includes("<p>{outer}</p>"));
});

test("useForm of another library is left alone", () => {
  const repo = new Repo({
    "form.tsx": `import { useForm } from "@mantine/form";
import type { FieldValues } from "react-hook-form";
export function Form() {
  const { register, watch } = useForm();
  const title = watch("title");
  return <input {...register("title")} value={title} />;
}
`,
  });
  assert.deepEqual(repo.joined(), []);
});

test("What the server sent stops at the inputs: saving takes someone", () => {
  const repo = new Repo({
    "app/api/user/route.ts": `export async function GET() {
  const name = "Ada";
  return Response.json({ name });
}
export async function POST(request: Request) {
  const { name } = await request.json();
  store(name);
  return Response.json({});
}
`,
    "form.tsx": `${IMPORT}export function Form() {
  const { register, reset, handleSubmit } = useForm();
  const load = async () => {
    const response = await fetch("/api/user");
    const user = await response.json();
    reset({ name: user.name });
  };
  const save = async (data: any) => {
    await fetch("/api/user", { method: "POST", body: JSON.stringify({ name: data.name }) });
  };
  return (
    <form onSubmit={handleSubmit(save)}>
      <input {...register("name")} />
    </form>
  );
}
`,
  });
  const reached = repo.reaches("app/api/user/route.ts", 'const name = "Ada"');
  assert.ok(reached.includes('<input {...register("name")} />'));
  assert.ok(!reached.includes("store(name);"));
  assert.ok(repo.reaches("form.tsx", 'register("name")').includes("store(name);"));
});
