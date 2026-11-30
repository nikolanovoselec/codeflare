package s3

import (
	"context"
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	_ "github.com/rclone/rclone/backend/local"
	"github.com/rclone/rclone/fs"
	"github.com/rclone/rclone/fs/config/configmap"
	"github.com/rclone/rclone/fs/operations"
)

func TestCodeflareRestoreGetBudget(t *testing.T) {
	backend, err := fs.Find("s3")
	if err != nil { t.Fatal(err) }
	for _, tc := range []struct { name string; status, requests int; stall, stream, policy, skipped bool }{
		{"isolated 503", 503, 2, false, false, false, true},
		{"stalled response", 200, 1, true, false, false, true},
		{"healthy body", 200, 1, false, true, false, false},
		{"protected policy", 503, 1, false, false, true, false},
		{"invalid credentials", 403, 1, false, false, false, false},
		{"rate limited once", 429, 2, false, true, false, false},
		{"rate limit persists", 429, 2, false, false, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const identity = `"12345678901234567890123456789012"`
			journal := filepath.Join(t.TempDir(), "restore-skipped.jsonl")
			t.Setenv("CODEFLARE_RCLONE_RESTORE_REPORT", journal)
			var gets atomic.Int32
			peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("ETag", identity)
				w.Header().Set("Last-Modified", "Sun, 22 Nov 2026 13:00:00 GMT")
				if r.Method == http.MethodHead { w.Header().Set("Content-Length", "2"); return }
				request := gets.Add(1)
				if tc.status == 429 && request == 1 { w.WriteHeader(429); return }
				if tc.stall { <-r.Context().Done(); return }
				if tc.policy { w.Header().Set("X-Codeflare-Restore-Blocked", "1") }
				if tc.stream {
					w.Header().Set("Content-Length", "2")
					_, _ = io.WriteString(w, "a")
					w.(http.Flusher).Flush()
					time.Sleep(5200 * time.Millisecond)
					_, _ = io.WriteString(w, "b")
					return
				}
				w.WriteHeader(tc.status)
			}))
			defer peer.Close()
			ctx := context.Background()
			cfg := fs.ConfigMap(backend.Prefix, backend.Options, "fixture", configmap.Simple{
				"provider":"Cloudflare", "endpoint":peer.URL, "force_path_style":"true", "no_check_bucket":"true",
				"access_key_id":"fixture", "secret_access_key":"fixture",
			})
			remote, err := backend.NewFs(ctx, "fixture", "bucket", cfg)
			if err != nil { t.Fatal(err) }
			obj, err := remote.NewObject(ctx, "cache [1].json")
			if err != nil { t.Fatal(err) }
			start := time.Now()
			body, err := obj.Open(ctx)
			if tc.stream {
				if err != nil { t.Fatal(err) }
				defer body.Close()
				if data, err := io.ReadAll(body); err != nil || string(data) != "ab" { t.Fatalf("healthy stream failed: %q %v", data, err) }
			} else if err == nil || time.Since(start) > 6*time.Second { t.Fatalf("unbounded or successful failed request: %v", err) }
			if int(gets.Load()) != tc.requests { t.Fatalf("GETs: got %d, want %d", gets.Load(), tc.requests) }
			data, err := os.ReadFile(journal)
			if tc.skipped {
				if err != nil || !bytes.Contains(data, []byte(`"key":"cache [1].json"`)) || !bytes.Contains(data, []byte(`12345678901234567890123456789012`)) { t.Fatalf("missing failed object identity: %q %v", data, err) }
			} else if !os.IsNotExist(err) { t.Fatalf("unexpected skipped identity: %s %v", data, err) }
		})
	}
}

// Exercise the shipped copy and S3 upload path, including the If-Match header
// and a rival write between successful PUT and readback.
func TestCodeflareConditionalRestoreRepair(t *testing.T) {
	const original = `"00000000000000000000000000000001"`
	const replacement = `"00000000000000000000000000000002"`
	const rival = `"00000000000000000000000000000003"`
	for _, scenario := range []string{"available", "missing condition", "rival before PUT", "rival after PUT"} {
		t.Run(scenario, func(t *testing.T) {
			root := t.TempDir()
			receipt := filepath.Join(root, "receipt")
			t.Setenv("CODEFLARE_RCLONE_RESTORE_REPAIR", receipt)
			local := filepath.Join(root, "local")
			if err := os.Mkdir(local, 0700); err != nil { t.Fatal(err) }
			if err := os.WriteFile(filepath.Join(local, "rebuilt.json"), []byte("rebuilt"), 0600); err != nil { t.Fatal(err) }
			var mu sync.Mutex
			remoteTag, remoteBody := original, "unavailable"
			deleted := false
			if scenario == "rival before PUT" { remoteTag, remoteBody = rival, "rival saved" }
			peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				defer mu.Unlock()
				if r.URL.Path != "/bucket/cache.json" { w.WriteHeader(404); return }
				w.Header().Set("Last-Modified", "Sun, 22 Nov 2026 13:00:00 GMT")
				switch r.Method {
				case http.MethodHead, http.MethodGet:
					w.Header().Set("ETag", remoteTag)
					w.Header().Set("Content-Length", strconv.Itoa(len(remoteBody)))
					if r.Method == http.MethodGet { _, _ = io.WriteString(w, remoteBody) }
				case http.MethodPut:
					if r.Header.Get("If-Match") != remoteTag { w.WriteHeader(412); return }
					body, err := io.ReadAll(r.Body)
					if err != nil { w.WriteHeader(500); return }
					remoteTag, remoteBody = replacement, string(body)
					w.Header().Set("ETag", replacement)
					if scenario == "rival after PUT" { remoteTag, remoteBody = rival, "rival saved" }
				case http.MethodDelete:
					deleted = true
				default:
					w.WriteHeader(405)
				}
			}))
			defer peer.Close()
			ctx, ci := fs.AddConfig(context.Background())
			ci.IgnoreTimes, ci.Inplace, ci.IgnoreChecksum = true, true, true
			ci.LowLevelRetries = 1
			if scenario != "missing condition" { ci.UploadHeaders = []*fs.HTTPOption{{Key: "If-Match", Value: original}} }
			backend, err := fs.Find("s3")
			if err != nil { t.Fatal(err) }
			cfg := fs.ConfigMap(backend.Prefix, backend.Options, "fixture", configmap.Simple{
				"provider":"Cloudflare", "endpoint":peer.URL, "force_path_style":"true", "no_check_bucket":"true",
				"access_key_id":"fixture", "secret_access_key":"fixture",
			})
			remote, err := backend.NewFs(ctx, "fixture", "bucket", cfg)
			if err != nil { t.Fatal(err) }
			source, err := fs.NewFs(ctx, local)
			if err != nil { t.Fatal(err) }
			err = operations.CopyFile(ctx, remote, source, "cache.json", "rebuilt.json")
			data, readErr := os.ReadFile(receipt)
			mu.Lock()
			actualBody, actualTag, wasDeleted := remoteBody, remoteTag, deleted
			mu.Unlock()
			if wasDeleted { t.Fatal("repair attempted to delete the destination") }
			switch scenario {
			case "available":
				if err != nil || actualBody != "rebuilt" || actualTag != replacement { t.Fatalf("conditional repair did not publish: %v", err) }
				// A fresh ordinary read can admit the repaired bytes without quarantine.
				object, err := remote.NewObject(ctx, "cache.json")
				if err != nil { t.Fatal(err) }
				reader, err := object.Open(ctx)
				if err != nil { t.Fatal(err) }
				defer reader.Close()
				if body, err := io.ReadAll(reader); err != nil || string(body) != "rebuilt" { t.Fatalf("restore readback failed: %q (%v)", body, err) }
			case "missing condition":
				if err == nil || actualBody != "unavailable" || actualTag != original { t.Fatalf("missing fence modified remote: %v", err) }
			default:
				if err == nil || actualBody != "rival saved" || actualTag != rival { t.Fatalf("rival bytes were not preserved: %v", err) }
			}
			if scenario == "rival before PUT" || scenario == "missing condition" {
				if !os.IsNotExist(readErr) { t.Fatal("rejected write produced a receipt") }
			} else if readErr != nil || strings.TrimSpace(string(data)) != replacement {
				t.Fatalf("expected our PUT identity, got %q (%v)", data, readErr)
			}
		})
	}
}

// Strict egress reattaches SSE-C unless the scoped fallback opts out. The
// provider rejects SSE-C on a plain object; only verified empty reads can pass.
func TestCodeflareHermesEmptyRead(t *testing.T) {
	backend, err := fs.Find("s3")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, optIn, head, body string
		headOK, getOK           bool
	}{
		{"empty", "1", "", "", true, true},
		{"not opted in", "", "", "", false, false},
		{"plain nonempty", "1", "x", "x", false, false},
		{"changed after HEAD", "1", "", "x", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("CODEFLARE_RCLONE_HERMES_EMPTY_READ", tc.optIn)
			peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/bucket/memory.md" {
					w.WriteHeader(http.StatusNotFound)
					return
				}
				if r.Header.Get("X-Amz-Server-Side-Encryption-Customer-Key") != "" ||
					r.Header.Get("X-Codeflare-Hermes-Empty-Read") != "1" {
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				body := tc.body
				if r.Method == http.MethodHead {
					body = tc.head
				}
				w.Header().Set("Content-Length", strconv.Itoa(len(body)))
				w.Header().Set("ETag", `"00000000000000000000000000000000"`)
				w.Header().Set("Last-Modified", "Sun, 22 Nov 2026 13:00:00 GMT")
				w.WriteHeader(http.StatusOK)
				if r.Method != http.MethodHead {
					_, _ = io.WriteString(w, body)
				}
			}))
			defer peer.Close()
			ctx := context.Background()
			// Use the same registered backend defaults as a normal remote.
			config := fs.ConfigMap(backend.Prefix, backend.Options, "fixture", configmap.Simple{
				"provider": "Cloudflare", "endpoint": peer.URL, "force_path_style": "true", "no_check_bucket": "true",
				"access_key_id": "fixture", "secret_access_key": "fixture", "sse_customer_algorithm": "AES256",
				"sse_customer_key_base64": base64.StdEncoding.EncodeToString(make([]byte, 32)),
			})
			remote, err := backend.NewFs(ctx, "fixture", "bucket", config)
			if err != nil {
				t.Fatal(err)
			}
			obj, err := remote.NewObject(ctx, "memory.md")
			if (err == nil) != tc.headOK {
				t.Fatalf("HEAD: want success %t, got %v", tc.headOK, err)
			}
			if err != nil {
				return
			}
			reader, err := obj.Open(ctx)
			if (err == nil) != tc.getOK {
				t.Fatalf("GET: want success %t, got %v", tc.getOK, err)
			}
			if err == nil {
				defer reader.Close()
				data, err := io.ReadAll(reader)
				if err != nil || len(data) != 0 {
					t.Fatalf("expected empty read, got %d bytes and error %v", len(data), err)
				}
			}
		})
	}
}
