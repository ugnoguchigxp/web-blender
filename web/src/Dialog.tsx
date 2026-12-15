import { type ReactNode, useEffect, useRef } from "react";
export function Dialog({
	title,
	variant,
	children,
	onClose,
	error,
	saving,
}: {
	title: string;
	variant: "code" | "restore" | "printDialog";
	children: ReactNode;
	onClose: () => void;
	error: string;
	saving: boolean;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	useEffect(() => {
		const modal = ref.current;
		modal?.showModal();
		return () => modal?.close();
	}, []);
	return (
		<dialog
			ref={ref}
			aria-label={title}
			className={`dialog ${variant}`}
			onCancel={(e) => {
				e.preventDefault();
				if (!saving) onClose();
			}}
		>
			{children}
			{error && (
				<div className="warn" role="alert">
					{error}
				</div>
			)}
		</dialog>
	);
}
