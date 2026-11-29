export default function AuthShell({ title, subtitle, corner, children }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-b from-brand-50 to-white px-4">
      <div className="relative w-full max-w-sm rounded-2xl bg-white p-6 shadow-lg sm:p-8">
        {corner && <div className="absolute right-4 top-4">{corner}</div>}
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-brand-500 text-xl font-bold text-white">
            ⚡
          </div>
          <h1 className="text-xl font-semibold">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
        </div>
        {children}
      </div>
    </main>
  );
}
