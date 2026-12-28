export function GuessCheckbox({ checked, disabled, onChange }: {
	checked: boolean;
	disabled: boolean;
	onChange: (checked: boolean) => void;
}) {
	return (
		<label className="mt-1 flex min-h-11 w-fit max-w-full cursor-pointer items-center gap-2 text-sm text-[var(--text-secondary)] sm:min-h-8">
			<input
				type="checkbox"
				data-testid="practice-guessed"
				className="size-3.5 shrink-0 accent-primary"
				checked={checked}
				disabled={disabled}
				onChange={event => onChange(event.target.checked)}
			/>
			<span>这题是猜的{checked && <span className="text-xs">（照常计分，不算独立答对）</span>}</span>
		</label>
	);
}
