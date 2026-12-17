package voice

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"unsafe"
)

// Vosk is loaded dynamically so a missing native library or model only makes
// voice unavailable; it never prevents Jervis from building or starting. The
// model and DLL stay under models/ (gitignored) or the user data directory.
type voskLibrary struct {
	dll       *syscall.DLL
	modelNew  *syscall.Proc
	modelFree *syscall.Proc
	recNew    *syscall.Proc
	recNewGrm *syscall.Proc
	recFree   *syscall.Proc
	accept    *syscall.Proc
	partial   *syscall.Proc
	final     *syscall.Proc
	result    *syscall.Proc
	reset     *syscall.Proc
}

// callVoskNewRecognizer is implemented in vosk_amd64.s because the Vosk
// constructor takes a C float rate and Go's syscall package only fills the
// integer argument registers.
//
//go:noescape
func callVoskNewRecognizer(fn, model uintptr, sampleRate float32, grammar uintptr) uintptr

// callVoskStack is implemented in vosk_amd64.s as a plain SyscallN
// equivalent.
//
//go:noescape
func callVoskStack(fn, a1, a2, a3 uintptr) uintptr

var (
	kernel32          = syscall.NewLazyDLL("kernel32.dll")
	loadLibraryExW    = kernel32.NewProc("LoadLibraryExW")
	alteredSearchPath = uintptr(0x00000008) // LOAD_WITH_ALTERED_SEARCH_PATH
)

// loadLibraryWithDependencies loads a native library and resolves its sibling
// DLLs (the Vosk wheel ships MinGW runtimes next to libvosk.dll) from the
// library's own directory. Plain LoadLibrary would only search the executable
// directory, PATH and the current directory.
func loadLibraryWithDependencies(path string) (*syscall.DLL, error) {
	if !filepath.IsAbs(path) {
		return syscall.LoadDLL(path)
	}
	pointer, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	handle, _, callErr := loadLibraryExW.Call(
		uintptr(unsafe.Pointer(pointer)),
		0,
		alteredSearchPath,
	)
	runtime.KeepAlive(pointer)
	if handle == 0 {
		if callErr != nil && callErr != syscall.Errno(0) {
			return nil, callErr
		}
		return nil, fmt.Errorf("LoadLibraryEx failed for %s", path)
	}
	return &syscall.DLL{Name: path, Handle: syscall.Handle(handle)}, nil
}

func loadVosk(modelsDir string) (*voskLibrary, error) {
	path, err := findVoskLibrary(modelsDir)
	if err != nil {
		return nil, err
	}
	dll, err := loadLibraryWithDependencies(path)
	if err != nil {
		return nil, fmt.Errorf("%w: load %s: %v", ErrUnavailable, path, err)
	}
	lib := &voskLibrary{dll: dll}
	required := []struct {
		target **syscall.Proc
		name   string
	}{
		{&lib.modelNew, "vosk_model_new"},
		{&lib.modelFree, "vosk_model_free"},
		{&lib.recNew, "vosk_recognizer_new"},
		{&lib.recNewGrm, "vosk_recognizer_new_grm"},
		{&lib.recFree, "vosk_recognizer_free"},
		{&lib.accept, "vosk_recognizer_accept_waveform"},
		{&lib.partial, "vosk_recognizer_partial_result"},
		{&lib.final, "vosk_recognizer_final_result"},
		{&lib.result, "vosk_recognizer_result"},
	}
	for _, entry := range required {
		proc, findErr := dll.FindProc(entry.name)
		if findErr != nil {
			dll.Release()
			return nil, fmt.Errorf("%w: %s is missing from %s", ErrUnavailable, entry.name, path)
		}
		*entry.target = proc
	}
	if proc, findErr := dll.FindProc("vosk_recognizer_reset"); findErr == nil {
		lib.reset = proc
	}
	return lib, nil
}

func findVoskLibrary(modelsDir string) (string, error) {
	candidates := []string{}
	if custom := strings.TrimSpace(os.Getenv("JERVIS_VOSK_LIB")); custom != "" {
		candidates = append(candidates, custom)
	}
	if modelsDir != "" {
		candidates = append(candidates, filepath.Join(modelsDir, "libvosk.dll"))
	}
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "libvosk.dll"))
	}
	if cwd, err := os.Getwd(); err == nil {
		candidates = append(candidates, filepath.Join(cwd, "libvosk.dll"))
	}
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate, nil
		}
	}
	// Let Windows search PATH as a last resort.
	if dll, err := syscall.LoadDLL("libvosk.dll"); err == nil {
		_ = dll.Release()
		return "libvosk.dll", nil
	}
	return "", fmt.Errorf("%w: libvosk.dll not found; run pnpm models or set JERVIS_VOSK_LIB", ErrUnavailable)
}

func findVoskModel(modelsDir string) (string, error) {
	if custom := strings.TrimSpace(os.Getenv("JERVIS_VOSK_MODEL")); custom != "" {
		if info, err := os.Stat(custom); err == nil && info.IsDir() {
			return custom, nil
		}
	}
	if modelsDir == "" {
		return "", fmt.Errorf("%w: no models directory", ErrUnavailable)
	}
	entries, err := os.ReadDir(modelsDir)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	preferred := ""
	fallback := ""
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "vosk-model") {
			continue
		}
		candidate := filepath.Join(modelsDir, entry.Name())
		if fallback == "" {
			fallback = candidate
		}
		if strings.Contains(entry.Name(), "small") || strings.Contains(entry.Name(), "en-us") {
			preferred = candidate
			break
		}
	}
	if preferred != "" {
		return preferred, nil
	}
	if fallback != "" {
		return fallback, nil
	}
	return "", fmt.Errorf("%w: no vosk-model directory under %s", ErrUnavailable, modelsDir)
}

// grammarWords keeps the recogniser inside the local command vocabulary.
// Individual words and the wake phrase are included; [unk] lets Vosk absorb
// background noise without producing a plausible command.
var grammarWords = []string{
	"[unk]",
	"hey jervis", "hey jarvis", "hey", "hi", "hello", "okay", "ok", "jervis", "jarvis",
	"please", "create", "make", "add", "build", "draw", "a", "an", "the", "this", "that",
	"cube", "box", "sphere", "ball", "mobius", "band", "torus", "donut", "cylinder", "cone",
	"plane", "plane", "pyramid", "tetrahedron", "icosahedron", "dodecahedron", "octahedron",
	"save", "store", "keep", "preserve", "creation", "project", "scene", "work", "everything",
	"undo", "redo", "delete", "remove", "clear", "rotate", "move", "scale", "turn", "spin",
	"transparent", "transparency", "opacity", "wireframe", "edges", "vertices", "diagonals",
	"show", "hide", "display", "radius", "height", "width", "depth", "segments", "size",
	"length", "thickness", "resolution", "degrees", "degree", "millimeters", "millimetres",
	"millimeter", "millimetre", "centimeters", "centimetres", "meters", "metres", "inches",
	"mm", "cm", "in", "m", "percent", "by", "to", "around", "on", "off", "it", "them",
	"red", "green", "blue", "white", "black", "yellow", "orange", "purple", "gray", "grey",
	"zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
	"eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen",
	"eighteen", "nineteen", "twenty", "thirty", "forty", "fifty", "sixty", "seventy",
	"eighty", "ninety", "hundred", "thousand",
}

type voskRecognizer struct {
	mu         sync.Mutex
	lib        *voskLibrary
	model      uintptr
	recognizer uintptr
	closed     bool
}

func newVoskRecognizer(modelsDir string, grammar bool) (Recognizer, error) {
	modelPath, err := findVoskModel(modelsDir)
	if err != nil {
		return nil, err
	}
	lib, err := loadVosk(modelsDir)
	if err != nil {
		return nil, err
	}
	modelCString, err := syscall.BytePtrFromString(modelPath)
	if err != nil {
		lib.dll.Release()
		return nil, err
	}
	model := callVoskStack(lib.modelNew.Addr(), uintptr(unsafe.Pointer(modelCString)), 0, 0)
	runtime.KeepAlive(modelCString)
	if model == 0 {
		lib.dll.Release()
		return nil, fmt.Errorf("%w: vosk_model_new failed for %s", ErrUnavailable, modelPath)
	}

	var recognizer uintptr
	if grammar {
		encoded, _ := json.Marshal(grammarWords)
		grammarCString, err := syscall.BytePtrFromString(string(encoded))
		if err == nil {
			recognizer = callVoskNewRecognizer(
				lib.recNewGrm.Addr(),
				model,
				float32(sampleRate),
				uintptr(unsafe.Pointer(grammarCString)),
			)
			runtime.KeepAlive(grammarCString)
		}
	}
	if recognizer == 0 {
		recognizer = callVoskNewRecognizer(
			lib.recNew.Addr(),
			model,
			float32(sampleRate),
			0,
		)
	}
	if recognizer == 0 {
		callVoskStack(lib.modelFree.Addr(), model, 0, 0)
		lib.dll.Release()
		return nil, fmt.Errorf("%w: vosk_recognizer_new failed", ErrUnavailable)
	}
	return &voskRecognizer{lib: lib, model: model, recognizer: recognizer}, nil
}

func (v *voskRecognizer) Accept(frame []int16) (string, string, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.closed || v.recognizer == 0 {
		return "", "", nil
	}
	bytes := make([]byte, len(frame)*2)
	for index, sample := range frame {
		bytes[index*2] = byte(uint16(sample))
		bytes[index*2+1] = byte(uint16(sample) >> 8)
	}
	result := int16Call(v.lib.accept, v.recognizer, bytes)
	if result == 1 {
		return "", v.readText(v.lib.result), nil
	}
	return v.readText(v.lib.partial), "", nil
}

func int16Call(proc *syscall.Proc, recognizer uintptr, data []byte) int {
	if len(data) == 0 {
		return 0
	}
	result := callVoskStack(
		proc.Addr(),
		recognizer,
		uintptr(unsafe.Pointer(&data[0])),
		uintptr(len(data)),
	)
	runtime.KeepAlive(data)
	return int(result)
}

func (v *voskRecognizer) readText(proc *syscall.Proc) string {
	if proc == nil || v.recognizer == 0 {
		return ""
	}
	pointer := callVoskStack(proc.Addr(), v.recognizer, 0, 0)
	if pointer == 0 {
		return ""
	}
	raw := cString(pointer)
	if raw == "" {
		return ""
	}
	var parsed struct {
		Text    string `json:"text"`
		Partial string `json:"partial"`
	}
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return ""
	}
	if parsed.Partial != "" {
		return strings.TrimSpace(parsed.Partial)
	}
	return strings.TrimSpace(parsed.Text)
}

func cString(pointer uintptr) string {
	if pointer == 0 {
		return ""
	}
	buffer := make([]byte, 0, 128)
	for offset := uintptr(0); offset < 1<<20; offset++ {
		value := *(*byte)(unsafe.Pointer(pointer + offset))
		if value == 0 {
			break
		}
		buffer = append(buffer, value)
	}
	return string(buffer)
}

func (v *voskRecognizer) Reset() {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.closed || v.recognizer == 0 || v.lib.reset == nil {
		return
	}
	callVoskStack(v.lib.reset.Addr(), v.recognizer, 0, 0)
}

func (v *voskRecognizer) Close() {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.closed {
		return
	}
	v.closed = true
	if v.recognizer != 0 {
		callVoskStack(v.lib.recFree.Addr(), v.recognizer, 0, 0)
		v.recognizer = 0
	}
	if v.model != 0 {
		callVoskStack(v.lib.modelFree.Addr(), v.model, 0, 0)
		v.model = 0
	}
	if v.lib != nil && v.lib.dll != nil {
		v.lib.dll.Release()
	}
}
