import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";

export default function PolicyLayout({ children }) {
  return (
    <>
      <div className="print:hidden"><Navbar /></div>
      <main
        id="main-content"
        className="min-h-screen bg-slate-50 font-sans text-slate-950 selection:bg-blue-100 selection:text-blue-950 print:bg-white print:text-black [&_:focus-visible]:outline [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-4 [&_:focus-visible]:outline-blue-700"
        data-theme="light"
      >
        {children}
      </main>
      <div className="print:hidden"><Footer /></div>
    </>
  );
}
