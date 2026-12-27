const result = http.post(MAESTRO_CHROME, {
    headers: { "X-Step": STEP },
    body: "",
});
if (!result.ok) throw new Error(STEP + ": " + result.body);
