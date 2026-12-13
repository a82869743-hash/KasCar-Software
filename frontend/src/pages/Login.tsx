import { useState, useEffect, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useAuth } from '../context/AuthContext';
import api from '../api/axios';

import { BRAND } from '../config/brand';
import carImg from '../assets/login-car.webp';

/* Keyframes for the animated scene on the charcoal panel. */
const SCENE_CSS = `
@keyframes lx-road { from { transform: translateX(0); } to { transform: translateX(-80px); } }
@keyframes lx-city { from { transform: translateX(0); } to { transform: translateX(-600px); } }
@keyframes lx-bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-1.2px); } }
@keyframes lx-glow { 0%, 100% { opacity: .7; transform: scale(1); } 50% { opacity: 1; transform: scale(1.06); } }
@keyframes lx-streak { 0% { transform: translateX(60px); opacity: 0; } 30% { opacity: .9; } 100% { transform: translateX(-160px); opacity: 0; } }
.lx-road { animation: lx-road .45s linear infinite; }
.lx-city { animation: lx-city 40s linear infinite; }
.lx-car { animation: lx-bob .8s ease-in-out infinite; }
.lx-glow { transform-box: fill-box; transform-origin: center; animation: lx-glow 6s ease-in-out infinite; }
.lx-streak { animation: lx-streak 1.2s linear infinite; }
@media (prefers-reduced-motion: reduce) {
  .lx-road, .lx-city, .lx-car, .lx-glow, .lx-streak { animation: none; }
}
`;

/* Line-art skyline, drawn twice so it loops seamlessly. */
const SKYLINE = 'M0 120 V92 H30 V70 H52 V96 H80 V60 H96 V48 H112 V60 H128 V100 H160 V78 H190 V100 H214 V56 H246 V104 H276 V84 H300 V66 H322 V100 H352 V74 H372 V52 H392 V74 H410 V106 H446 V80 H478 V96 H500 V62 H530 V100 H560 V86 H600 V120';

/* The car photo has a pure black background, like the panel; "lighten" drops that black so
   the road and streaks show around the car. Position matches the SVG scene (viewBox 600 x 280). */

function SceneBackdrop() {
  return (
    <svg viewBox="0 0 600 280" className="w-full h-auto" role="img" aria-label="A black and orange sports car driving past a city skyline">
      <style>{SCENE_CSS}</style>

      <defs>
        <radialGradient id="lx-glow-fill">
          <stop offset="0%" stopColor="#F97316" stopOpacity={0.5} />
          <stop offset="100%" stopColor="#F97316" stopOpacity={0} />
        </radialGradient>
      </defs>

      {/* Warm light on the floor under the car */}
      <ellipse className="lx-glow" cx={300} cy={258} rx={290} ry={26} fill="url(#lx-glow-fill)" />

      {/* Skyline (parallax) */}
      <g className="lx-city" opacity={0.18} transform="translate(0 -18)">
        <path d={SKYLINE} fill="none" stroke="#F5EFE6" strokeWidth={1.5} />
        <path d={SKYLINE} transform="translate(600 0)" fill="none" stroke="#F5EFE6" strokeWidth={1.5} />
      </g>

      {/* Speed streaks behind the car */}
      {[{ y: 160, d: '0s' }, { y: 186, d: '.4s' }, { y: 212, d: '.8s' }, { y: 236, d: '.2s' }].map((s) => (
        <line key={s.y} className="lx-streak" style={{ animationDelay: s.d }} x1={0} y1={s.y} x2={70} y2={s.y} stroke="#FB923C" strokeWidth={2} strokeLinecap="round" />
      ))}


      {/* Road */}
      <line x1={0} y1={256} x2={600} y2={256} stroke="#F5EFE6" strokeOpacity={0.3} strokeWidth={1.5} />
      <g className="lx-road">
        {Array.from({ length: 10 }, (_, i) => (
          <line key={i} x1={i * 80} y1={272} x2={i * 80 + 40} y2={272} stroke="#F5EFE6" strokeOpacity={0.22} strokeWidth={3} strokeLinecap="round" />
        ))}
      </g>
    </svg>
  );
}

function GarageScene() {
  return (
    <div className="relative">
      <SceneBackdrop />
      <img
        src={carImg}
        alt=""
        className="lx-car absolute"
        style={{
          left: '4%',
          width: '92%',
          top: '22.5%',
          mixBlendMode: 'lighten',
        }}
      />
    </div>
  );
}

export default function Login() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const { login, isAuthenticated } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (isAuthenticated) {
      navigate('/dashboard', { replace: true });
    }
  }, [isAuthenticated, navigate]);

  if (isAuthenticated) {
    return null;
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const res = await api.post('/auth/login', { username, password });
      login(res.data.token, res.data.user);
      navigate('/dashboard', { replace: true });
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      setError(msg || 'Login failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const inputClass =
    'block w-full pl-8 pr-3 py-3 bg-transparent border-0 border-b border-[#C9BBA5] rounded-none text-[#1A1A1A] placeholder:text-[#A0958A] focus:ring-0 focus:border-orange-600 transition-colors text-[15px]';

  return (
    <div className="flex min-h-screen font-body overflow-hidden bg-[#F5EFE6]">

      {/* ═══ LEFT: Charcoal editorial panel with animated scene ═══ */}
      <div className="hidden lg:flex w-7/12 relative overflow-hidden bg-black flex-col justify-between p-14 xl:p-16">
        {/* Fine grid texture */}
        <div
          className="absolute inset-0 opacity-[0.06] pointer-events-none"
          style={{ backgroundImage: 'linear-gradient(#F5EFE6 1px, transparent 1px), linear-gradient(90deg, #F5EFE6 1px, transparent 1px)', backgroundSize: '48px 48px', WebkitMaskImage: 'linear-gradient(to bottom, #000 30%, transparent 62%)', maskImage: 'linear-gradient(to bottom, #000 30%, transparent 62%)' }}
        />

        {/* Brand */}
        <div className="relative z-10 flex items-center gap-3">
          <div className="w-10 h-10 rounded-full border border-orange-500/60 flex items-center justify-center">
            <span className="material-symbols-outlined text-orange-400 text-xl">directions_car</span>
          </div>
          <div className="leading-tight">
            <p className="font-display text-[#F5EFE6] text-lg font-semibold">{BRAND.name}</p>
            <p className="text-[11px] uppercase tracking-[0.25em] text-[#A0958A]">{BRAND.city}</p>
          </div>
        </div>

        {/* Tagline */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7 }}
          className="relative z-10"
        >
          <p className="text-[11px] uppercase tracking-[0.3em] text-orange-400 mb-5">Garage management</p>
          <h2 className="font-display text-[#F5EFE6] text-6xl xl:text-7xl font-medium leading-[1.05]">
            <span className="italic">Craft,</span>
            <br />
            <span className="text-orange-500">in every detail.</span>
          </h2>
          <p className="mt-6 max-w-md text-[#A0958A] text-base leading-relaxed">
            Job cards, billing, staff and stock for {BRAND.name}, kept with the same care you give every car.
          </p>
        </motion.div>

        {/* Animated scene */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 1, delay: 0.3 }}
          className="relative z-10 -mx-4"
        >
          <GarageScene />
        </motion.div>
      </div>

      {/* ═══ RIGHT: Cream sign-in form ═══ */}
      <div className="w-full lg:w-5/12 flex flex-col px-6 sm:px-12 xl:px-16 py-10">
        {/* Mobile brand */}
        <div className="lg:hidden flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-full bg-[#1A1A1A] flex items-center justify-center">
            <span className="material-symbols-outlined text-orange-400 text-xl">directions_car</span>
          </div>
          <p className="font-display text-[#1A1A1A] text-lg font-semibold">{BRAND.name}</p>
        </div>

        <div className="flex-1 flex items-center">
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.15 }}
            className="w-full max-w-sm mx-auto"
          >
            <div className="mb-10">
              <div className="h-px w-10 bg-orange-600 mb-6" />
              <h1 className="font-display text-4xl font-semibold text-[#1A1A1A]">Sign in</h1>
              <p className="mt-2 text-[#6B6155] text-sm">Welcome back. Enter your details to continue.</p>
            </div>

            <form className="space-y-7" onSubmit={handleSubmit}>
              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -8 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="bg-red-50 text-red-700 px-4 py-3 text-sm font-medium flex items-center gap-2 border-l-2 border-red-600"
                >
                  <span className="material-symbols-outlined text-lg">error</span>
                  {error}
                </motion.div>
              )}

              {/* Username */}
              <div>
                <label htmlFor="username" className="block text-[11px] font-semibold uppercase tracking-[0.2em] text-[#6B6155]">Username</label>
                <div className="relative group">
                  <span className="material-symbols-outlined absolute left-0 top-1/2 -translate-y-1/2 text-xl text-[#A0958A] group-focus-within:text-orange-600 transition-colors pointer-events-none">person</span>
                  <input
                    id="username"
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    disabled={loading}
                    required
                    className={inputClass}
                    placeholder="Your username"
                  />
                </div>
              </div>

              {/* Password */}
              <div>
                <div className="flex justify-between items-center">
                  <label htmlFor="password" className="block text-[11px] font-semibold uppercase tracking-[0.2em] text-[#6B6155]">Password</label>
                  <a className="text-xs font-medium text-orange-700 hover:underline" href="#">Forgot password?</a>
                </div>
                <div className="relative group">
                  <span className="material-symbols-outlined absolute left-0 top-1/2 -translate-y-1/2 text-xl text-[#A0958A] group-focus-within:text-orange-600 transition-colors pointer-events-none">lock</span>
                  <input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={loading}
                    required
                    className={`${inputClass} pr-10`}
                    placeholder="Your password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-0 top-1/2 -translate-y-1/2 text-[#A0958A] hover:text-orange-600 transition-colors"
                  >
                    <span className="material-symbols-outlined text-xl">{showPassword ? 'visibility_off' : 'visibility'}</span>
                  </button>
                </div>
              </div>

              {/* Remember */}
              <div className="flex items-center">
                <input
                  id="remember"
                  type="checkbox"
                  className="w-4 h-4 text-orange-600 bg-transparent border-[#C9BBA5] rounded-sm focus:ring-orange-500/30 cursor-pointer"
                />
                <label htmlFor="remember" className="ml-2 text-sm text-[#6B6155] cursor-pointer select-none">Keep me signed in on this device</label>
              </div>

              {/* Submit */}
              <motion.button
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.98 }}
                type="submit"
                disabled={loading}
                className="group w-full bg-[#1A1A1A] hover:bg-black text-[#F5EFE6] py-4 text-sm font-semibold uppercase tracking-[0.2em] transition-colors flex items-center justify-center gap-3 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {loading ? (
                  <>
                    <span className="material-symbols-outlined animate-spin text-lg">progress_activity</span>
                    Signing in...
                  </>
                ) : (
                  <>
                    Sign in
                    <span className="material-symbols-outlined text-lg text-orange-500 transition-transform group-hover:translate-x-1">arrow_forward</span>
                  </>
                )}
              </motion.button>

              {/* Demo Quick Login */}
              {import.meta.env.VITE_DEMO_MODE === 'true' && (
                <motion.button
                  whileHover={{ y: -1 }}
                  whileTap={{ scale: 0.98 }}
                  type="button"
                  onClick={async () => {
                    setUsername('admin');
                    setPassword('demo');
                    setLoading(true);
                    try {
                      const res = await api.post('/auth/login', { username: 'admin', password: 'demo' });
                      login(res.data.token, res.data.user);
                      navigate('/dashboard', { replace: true });
                    } catch {
                      setError('Demo login failed');
                    } finally {
                      setLoading(false);
                    }
                  }}
                  className="w-full border border-orange-600 text-orange-700 hover:bg-orange-50 py-3 text-sm font-semibold transition-colors flex items-center justify-center gap-2"
                >
                  <span className="material-symbols-outlined text-lg">science</span>
                  Quick Demo Login
                </motion.button>
              )}
            </form>
          </motion.div>
        </div>

        <p className="text-xs text-[#A0958A] text-center lg:text-left">© {new Date().getFullYear()} {BRAND.name}</p>
      </div>
    </div>
  );
}
