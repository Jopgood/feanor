import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes, InputHTMLAttributes, TextareaHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const button = cva(
	"inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-50 cursor-pointer",
	{
		variants: {
			variant: {
				default: "bg-primary text-white hover:bg-primary/90",
				outline: "border bg-background hover:bg-accent",
				blue: "border bg-background text-[#0b6bcb] hover:bg-accent",
				danger: "border bg-background text-red-600 hover:bg-red-50",
				ghost: "hover:bg-accent",
			},
			size: { default: "h-9 px-4", sm: "h-8 px-3" },
		},
		defaultVariants: { variant: "default", size: "default" },
	},
);

export function Button({
	className,
	variant,
	size,
	...props
}: ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof button>) {
	return <button className={cn(button({ variant, size }), className)} {...props} />;
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
	return (
		<input
			className={cn(
				"h-9 w-full rounded-md border bg-background px-3 text-sm placeholder:text-muted focus-visible:outline-2 focus-visible:outline-primary/30 disabled:opacity-50",
				className,
			)}
			{...props}
		/>
	);
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
	return (
		<textarea
			className={cn(
				"min-h-20 w-full resize-none rounded-md border bg-background px-3 py-2 text-sm placeholder:text-muted focus-visible:outline-2 focus-visible:outline-primary/30",
				className,
			)}
			{...props}
		/>
	);
}

const badge = cva("inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium", {
	variants: {
		tone: {
			amber: "bg-amber-100 text-amber-800",
			blue: "bg-blue-100 text-blue-800",
			green: "bg-green-100 text-green-800",
			red: "bg-red-100 text-red-700",
			grey: "bg-accent text-muted",
		},
	},
	defaultVariants: { tone: "grey" },
});

export function Badge({
	tone,
	className,
	...props
}: React.HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badge>) {
	return <span className={cn(badge({ tone }), className)} {...props} />;
}

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
	return <div className={cn("rounded-lg border bg-background", className)} {...props} />;
}

export function PageHeader({ children }: { children?: React.ReactNode }) {
	return <div className="mb-4 flex items-center justify-between gap-4">{children}</div>;
}
