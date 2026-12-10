import { ArrowRight, Keyboard } from 'lucide-react';
import Modal from './Modal.jsx';

// The guide is a paragraph of static copy: keep it out of the eager bundle and
// fetch it only when the user opens the help sheet.
export default function HelpDialog({ onClose }) {
  return (
    <Modal title="Minimalis di luar, bertenaga di dalam." description="Panduan cepat fitur Putra." onClose={onClose} className="help-modal">
      <div className="help-steps"><div><span>01</span><section><h3>Multi-Repositori Terintegrasi (GeulisTV, Bone TV, Goblog TV)</h3><p>Gunakan bilah <b>Repositori</b> di Beranda atau menu <b>Kelola Repositori</b> untuk menyaring ratusan saluran dari GeulisTV, Bone TV, Goblog TV, dan Nusantara. Bila satu saluran memiliki banyak sumber, tombol <b>Multi-Server</b> otomatis muncul di pemutar.</p></section></div><div><span>02</span><section><h3>Pindai Saluran &amp; Jadwal Acara</h3><p>Klik <b>Pindai Saluran</b> untuk memeriksa respons sumber. Gunakan pencarian dan filter waktu untuk mencari jadwal yang tersedia dari panduan komunitas; jadwal tidak menjamin siaran.</p></section></div><div><span>03</span><section><h3>Fitur Pemutar Lengkap (Nomor CH, Timer Tidur, Rasio, Mode Audio)</h3><p>Ketik angka <b>0–9</b> saat menonton untuk pindah channel ala TV, atur <b>Timer Tidur</b> (15–90 menit), ubah <b>Rasio Layar</b> (<kbd>R</kbd>), atau nyalakan <b>Mode Audio</b> (<kbd>A</kbd>) untuk hemat daya.</p></section></div></div><div className="shortcut-section"><h3><Keyboard size={17} />Jalan pintas keyboard</h3><div><span>Cari channel / repo</span><kbd>/</kbd><span>atau</span><kbd>Ctrl K</kbd></div><div><span>Tambah repo / playlist</span><kbd>N</kbd></div><div><span>Pindah nomor channel di pemutar</span><kbd>0</kbd>–<kbd>9</kbd></div><div><span>Navigasi remot TV</span><kbd>↑↓←→</kbd><span>OK untuk memilih</span></div><div><span>Channel sebelumnya / berikutnya</span><kbd>CH ±</kbd><span>atau Page Up / Down</span></div><div><span>Rasio layar / Mode Audio</span><kbd>R</kbd><kbd>A</kbd></div><div><span>Layar penuh / Suara / Tutup</span><kbd>F</kbd><kbd>M</kbd><kbd>Esc</kbd></div></div><div className="modal-actions"><button type="button" className="button button-primary" onClick={() => onClose}>Siap menonton<ArrowRight size={16} /></button></div>
    </Modal>
  );
}
