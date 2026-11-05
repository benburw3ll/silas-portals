# meal

The coach's meal plan as a daily checklist: meals, supplement and medication pins, the training split, End day and streaks, with AI plan import, edits and adherence questions.

- **Actions:** `meal.status`, the current state.
- **Events:** `meal.updated` (retained), sent when it changes.
- **Jobs:** `meal.refresh`, every 15 minutes.
- **Widget:** `ui/index.tsx`, in the glass family.
- **Data:** where it comes from, which tables it owns (`meal_*`), and, while v0.1 runs, what it reads from the v0.1 checkout and who owns that until the cutover.
